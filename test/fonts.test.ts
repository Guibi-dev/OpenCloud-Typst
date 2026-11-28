import { expect, test } from "bun:test";

import { createFontLoader } from "../src/fonts";

test("loads only the first usable local fallback family", async () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, "queryLocalFonts");
    const read: string[] = [];
    Object.defineProperty(globalThis, "queryLocalFonts", {
        configurable: true,
        value: async () =>
            ["Libertinus Serif", "Arial", "Other"].map((family) => ({
                family,
                blob: async () => {
                    read.push(family);
                    return new Blob([family]);
                },
            })),
    });
    try {
        const loader = createFontLoader();
        expect(await loader.enableLocalFonts()).toBe(true);
        expect((await loader.initial(false)).fonts).toHaveLength(1);
        expect(read).toEqual(["Libertinus Serif"]);
    } finally {
        if (original) Object.defineProperty(globalThis, "queryLocalFonts", original);
        else Reflect.deleteProperty(globalThis, "queryLocalFonts");
    }
});

test("downloads a matching font without waiting for other metadata requests", async () => {
    const original = globalThis.fetch;
    const pending = Promise.withResolvers<Response>();
    globalThis.fetch = ((input: string | URL | Request) => {
        const url = input instanceof Request ? input.url : input.toString();
        if (url.includes("/ofl/example/")) {
            return Promise.resolve(
                url.endsWith("METADATA.pb")
                    ? new Response('name: "Example"\nfilename: "Example.ttf"')
                    : new Response("font"),
            );
        }
        return pending.promise;
    }) as typeof fetch;
    try {
        const result = await Promise.race([
            createFontLoader().load("example"),
            Bun.sleep(1000).then(() => {
                throw new Error("Matching font was delayed");
            }),
        ]);
        expect(result).toHaveLength(1);
    } finally {
        pending.resolve(new Response(null, { status: 404 }));
        globalThis.fetch = original;
    }
});
