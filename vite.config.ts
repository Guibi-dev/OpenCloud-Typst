import { defineConfig } from "@opencloud-eu/extension-sdk";
import checker from "vite-plugin-checker";

export default defineConfig({
    name: "typst",
    plugins: [checker({ vueTsc: true, oxlint: { lintCommand: "oxlint ." } })],
    resolve: {
        alias: {
            "monaco-editor/esm/vs/editor/editor.api.js": "monaco-editor/editor/editor.api.js",
        },
    },
});
