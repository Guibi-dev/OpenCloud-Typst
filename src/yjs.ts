import type { YjsAdapter } from "@opencloud-eu/web-pkg";

export const typstYjsAdapter: YjsAdapter = {
    hydrate(doc, content) {
        if (typstYjsAdapter.hasContent(doc)) return;
        doc.transact(() => {
            doc.getMap("typst").set("crlf", content.includes("\r\n"));
            doc.getText("source").insert(0, content.replace(/\r\n?/g, "\n"));
        });
    },
    serialize(doc) {
        const source = doc.getText("source").toJSON();
        return doc.getMap("typst").get("crlf") ? source.replace(/\n/g, "\r\n") : source;
    },
    hasContent(doc) {
        return doc.getMap("typst").has("crlf");
    },
    reset(doc) {
        const source = doc.getText("source");
        doc.transact(() => {
            source.delete(0, source.length);
            doc.getMap("typst").delete("crlf");
        });
    },
};
