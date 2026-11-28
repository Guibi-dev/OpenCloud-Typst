<script setup lang="ts">
import {
    KeyCode,
    KeyMod,
    MarkerSeverity,
    editor,
    languages,
} from "monaco-editor/editor/editor.api.js";
import EditorWorker from "monaco-editor/editor/editor.worker.js?worker";
import { onMounted, onUnmounted, ref, watch } from "vue";
import { useGettext } from "vue3-gettext";
import { MonacoBinding } from "y-monaco";
import type { Awareness } from "y-protocols/awareness";
import "monaco-editor/editor/contrib/comment/browser/comment.js";
import "monaco-editor/editor/contrib/contextmenu/browser/contextmenu.js";
import "monaco-editor/editor/contrib/find/browser/findController.js";
import "monaco-editor/editor/contrib/gotoError/browser/gotoError.js";
import "monaco-editor/editor/contrib/hover/browser/hoverContribution.js";
import "monaco-editor/editor/contrib/linesOperations/browser/linesOperations.js";
import "monaco-editor/editor/contrib/multicursor/browser/multicursor.js";
import "monaco-editor/editor/contrib/wordOperations/browser/wordOperations.js";
import { type Text, UndoManager } from "yjs";

import { type TypstDiagnostic, editorRange } from "./diagnostics";
import { configuration, tokenizer } from "./typstLanguage";

const { $gettext } = useGettext();

const props = defineProps<{
    file?: { id: string; name: string; text: string; readOnly: boolean };
    dark: boolean;
    diagnostics: TypstDiagnostic[];
    sharedText: Text | null;
    awareness: Awareness | null;
}>();
const emit = defineEmits<{ change: [value: string]; save: [] }>();
const container = ref<HTMLDivElement>();
const models = new Map<string, editor.ITextModel>();
let instance: editor.IStandaloneCodeEditor | undefined;
const bindings = new Map<
    editor.ITextModel,
    { binding: MonacoBinding; undo: UndoManager; dispose: () => void }
>();
function currentUndo() {
    const model = instance?.getModel();
    return model && bindings.get(model)?.undo;
}
let collaborative: editor.IContextKey<boolean> | undefined;

if (!languages.getLanguages().some(({ id }) => id === "typst")) {
    languages.register({ id: "typst", extensions: [".typ"] });
    languages.setLanguageConfiguration("typst", configuration);
    languages.setMonarchTokensProvider("typst", tokenizer);
}

function showFile() {
    if (!instance) return;
    const previous = instance.getModel();
    if (previous) editor.setModelMarkers(previous, "typst", []);
    if (previous && bindings.get(previous)?.binding.ytext !== props.sharedText) {
        bindings.get(previous)?.binding.awareness?.setLocalStateField("selection", null);
    }
    const file = props.file;
    collaborative?.set(!!props.sharedText && !file?.readOnly);
    if (!file) {
        instance.setModel(null);
        return;
    }
    const language = /\.typ$/i.test(file.name) ? "typst" : "plaintext";
    let model = models.get(file.id);
    if (!model) {
        model = editor.createModel(file.text, language);
        models.set(file.id, model);
    } else {
        editor.setModelLanguage(model, language);
    }
    instance.setModel(model);
    instance.updateOptions({ readOnly: file.readOnly });
    const shared = props.sharedText;
    const doc = shared?.doc;
    const existing = bindings.get(model);
    if (shared && doc && existing?.binding.ytext !== shared) {
        existing?.dispose();
        model.setEOL(editor.EndOfLineSequence.LF);
        const binding = new MonacoBinding(shared, model, new Set([instance]), props.awareness);
        const undo = new UndoManager(shared, { trackedOrigins: new Set([binding]) });
        const dispose = () => {
            doc.off("destroy", dispose);
            bindings.delete(model);
            undo.destroy();
            binding.destroy();
        };
        doc.on("destroy", dispose);
        bindings.set(model, { binding, undo, dispose });
    }
    showDiagnostics();
}

function showDiagnostics() {
    const model = instance?.getModel();
    if (!model) return;
    editor.setModelMarkers(
        model,
        "typst",
        props.diagnostics.flatMap((diagnostic) => {
            const range = editorRange(diagnostic.range);
            if (!range) return [];
            const severity =
                diagnostic.severity === "error"
                    ? MarkerSeverity.Error
                    : diagnostic.severity === "warning"
                      ? MarkerSeverity.Warning
                      : MarkerSeverity.Hint;
            return [{ ...range, severity, message: diagnostic.message, source: "Typst" }];
        }),
    );
}

watch(() => props.diagnostics, showDiagnostics);

onMounted(() => {
    if (!container.value) return;
    globalThis.MonacoEnvironment ??= { getWorker: () => new EditorWorker() };
    instance = editor.create(container.value, {
        model: null,
        automaticLayout: true,
        ariaLabel: $gettext("Source editor"),
        theme: props.dark ? "vs-dark" : "vs",
        tabSize: 2,
        minimap: { enabled: false },
        scrollBeyondLastLine: false,
        padding: { top: 14, bottom: 12 },
    });
    instance.onDidChangeModelContent(() => {
        if (instance?.getModel() && !props.sharedText) emit("change", instance.getValue());
    });
    collaborative = instance.createContextKey("typstCollaborative", false);
    instance.addCommand(
        KeyMod.CtrlCmd | KeyCode.KeyZ,
        () => currentUndo()?.undo(),
        "typstCollaborative",
    );
    instance.addCommand(
        KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyZ,
        () => currentUndo()?.redo(),
        "typstCollaborative",
    );
    instance.addCommand(
        KeyMod.CtrlCmd | KeyCode.KeyY,
        () => currentUndo()?.redo(),
        "typstCollaborative",
    );
    instance.addCommand(KeyMod.CtrlCmd | KeyCode.KeyS, () => emit("save"));
    showFile();
});

watch(
    [
        () => props.file?.id,
        () => props.file?.name,
        () => props.file?.readOnly,
        () => props.sharedText,
    ],
    showFile,
);
watch(
    () => props.dark,
    (dark) => editor.setTheme(dark ? "vs-dark" : "vs"),
);
onUnmounted(() => {
    for (const { dispose } of bindings.values()) dispose();
    instance?.dispose();
    for (const model of models.values()) model.dispose();
});
</script>

<template>
    <div ref="container" class="source-editor" />
</template>

<style scoped>
.source-editor {
    min-width: 0;
    min-height: 0;
}
.source-editor :deep(.yRemoteSelection) {
    background: color-mix(in srgb, var(--oc-role-primary) 25%, transparent);
}
.source-editor :deep(.yRemoteSelectionHead) {
    border-inline-start: 2px solid var(--oc-role-primary);
}
</style>
