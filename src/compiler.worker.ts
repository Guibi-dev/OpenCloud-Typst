import wasm from "@myriaddreamin/typst-ts-web-compiler/wasm?url";

import { makeCompiler } from "./compile.ts";

let requestId = 0;
const requests = new Map<number, (message: ReplyMessage) => void>();
const fontRequests = new Map<number, (fonts: Uint8Array[]) => void>();

interface ReplyMessage {
    type: "file";
    id: number;
    bytes?: ArrayBuffer;
    error?: string;
}

interface CompileMessage {
    type: "compile";
    main: string;
    opened: string;
    source: string;
    fonts: ArrayBuffer[];
    pendingFonts: string[];
    diagnosticsOnly: boolean;
}

function readFile(path: string): Promise<Uint8Array | undefined> {
    return new Promise((resolve, reject) => {
        const id = ++requestId;
        requests.set(id, (message) => {
            if (message.error) reject(new Error(message.error));
            else resolve(message.bytes && new Uint8Array(message.bytes));
        });
        self.postMessage({ type: "read", id, path });
    });
}

async function fetchBytes(url: string) {
    const response = await fetch(url, { credentials: "omit" });
    if (response.status === 404 && url.startsWith("https://packages.typst.org/")) return;
    if (!response.ok) throw new Error(`Could not load ${url} (${response.status})`);
    return new Uint8Array(await response.arrayBuffer());
}

function loadFonts(families: string[]): Promise<Uint8Array[]> {
    return new Promise((resolve) => {
        const id = ++requestId;
        fontRequests.set(id, resolve);
        self.postMessage({ type: "fonts", id, families });
    });
}

self.onmessage = async ({
    data,
}: MessageEvent<
    | ReplyMessage
    | CompileMessage
    | {
          type: "fonts";
          id: number;
          fonts: ArrayBuffer[];
      }
>) => {
    if (data.type === "file") {
        requests.get(data.id)?.(data);
        requests.delete(data.id);
        return;
    }
    if (data.type === "fonts") {
        fontRequests.get(data.id)?.(data.fonts.map((font) => new Uint8Array(font)));
        fontRequests.delete(data.id);
        return;
    }

    try {
        const compile = await makeCompiler(
            async () => wasm,
            data.fonts.map((font) => new Uint8Array(font)),
            readFile,
            fetchBytes,
            loadFonts,
        );
        const result = await compile(
            data.main,
            data.opened,
            data.source,
            data.diagnosticsOnly,
            (pdf) => {
                self.postMessage({ type: "provisional", pdf });
            },
            data.pendingFonts,
        );
        self.postMessage({ type: "result", ...result });
    } catch (error) {
        self.postMessage({
            type: "error",
            error: error instanceof Error ? error.message : String(error),
        });
    }
};
