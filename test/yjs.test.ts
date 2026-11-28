import { expect, test } from "bun:test";

import { Doc, applyUpdate, encodeStateAsUpdate } from "yjs";

import { typstYjsAdapter as adapter } from "../src/yjs";

test("an empty saved document is hydrated only once and can be recovered", () => {
    const doc = new Doc();
    expect(adapter.hasContent(doc)).toBe(false);
    adapter.hydrate(doc, "");
    adapter.hydrate(doc, "old content");
    expect(adapter.hasContent(doc)).toBe(true);
    expect(adapter.serialize(doc)).toBe("");
    adapter.reset(doc);
    expect(adapter.hasContent(doc)).toBe(false);
    adapter.hydrate(doc, "fresh content");
    expect(adapter.serialize(doc)).toBe("fresh content");
});

test("two peers merge source edits and save it with its original CRLF line endings", () => {
    const first = new Doc();
    const second = new Doc();
    adapter.hydrate(first, "heading\r\nbody");
    applyUpdate(second, encodeStateAsUpdate(first));
    first.getText("source").insert(0, "= ");
    second.getText("source").insert(second.getText("source").length, "!");
    applyUpdate(first, encodeStateAsUpdate(second));
    applyUpdate(second, encodeStateAsUpdate(first));
    expect(first.getText("source").toJSON()).toBe("= heading\nbody!");
    expect(adapter.serialize(first)).toBe("= heading\r\nbody!");
    expect(adapter.serialize(second)).toBe(adapter.serialize(first));
});
