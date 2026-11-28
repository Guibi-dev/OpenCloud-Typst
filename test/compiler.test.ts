import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";

import { makeCompiler } from "../src/compile";
import { fromVirtual, projectFor, toVirtual, virtualRoot } from "../src/project";

test("uses the first opened file as entry point and its folder as root", () => {
    expect(projectFor("/project/chapters/part.typ")).toEqual({
        root: "/project/chapters",
        main: "/project/chapters/part.typ",
    });
    expect(projectFor("main.typ")).toEqual({ root: "", main: "/main.typ" });
    expect(toVirtual("", "/")).toBe(virtualRoot + "/document.typ");
    expect(fromVirtual("/project", virtualRoot + "/chapter #1.typ")).toBe(
        "/project/chapter #1.typ",
    );
    expect(fromVirtual("/project", virtualRoot + "/../private.typ")).toBeUndefined();
});

test("compiles a leaf draft, resolves computed dependencies and returns Typst diagnostics", async () => {
    const wasm = await readFile(
        new URL(
            "../node_modules/@myriaddreamin/typst-ts-web-compiler/pkg/typst_ts_web_compiler_bg.wasm",
            import.meta.url,
        ),
    );
    const encode = (source: string) => new TextEncoder().encode(source);
    const requested: string[] = [];
    const files = new Map([
        ["/main.typ", encode('#let name = "leaf.typ"\n#include ("chapters/" + name)')],
        [
            "/assets/shape.svg",
            encode(
                '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>',
            ),
        ],
    ]);
    const compile = await makeCompiler(
        async () => Uint8Array.from(wasm),
        [],
        async (path) => {
            const file = path.slice(virtualRoot.length);
            requested.push(file);
            return files.get(file);
        },
        async () => undefined,
    );

    const main = virtualRoot + "/main.typ";
    const leaf = virtualRoot + "/chapters/leaf.typ";
    const result = await compile(main, leaf, '#image("../assets/shape.svg")');
    expect(new TextDecoder().decode(result.pdf?.subarray(0, 5))).toBe("%PDF-");
    expect(requested).toEqual(["/main.typ", "/assets/shape.svg"]);

    const failing = await compile(main, leaf, '#include "missing.typ"');
    expect(failing.pdf).toBeUndefined();
    expect(failing.diagnostics?.map(({ message }) => message).join("\n")).toContain("missing.typ");
    expect((await compile(leaf, leaf, "#rect(width: 5pt)")).pdf).toBeDefined();
    const check = await compile(main, leaf, "#let x = [", true);
    expect(check.pdf).toBeUndefined();
    expect(check.diagnostics).toContainEqual(
        expect.objectContaining({
            path: leaf,
            range: "0:9-0:10",
            severity: "error",
            message: "unclosed delimiter",
        }),
    );
    const cleanCheck = await compile(leaf, leaf, "#rect(width: 5pt)", true);
    expect(cleanCheck.pdf).toBeUndefined();
    expect(cleanCheck.diagnostics ?? []).toEqual([]);
});
