<script setup lang="ts">
import type { Resource } from "@opencloud-eu/web-client";
import { DavPermission } from "@opencloud-eu/web-client/webdav";
import {
    type ActionExtension,
    type AppWrapperSlotHandlers,
    type FileActionOptions,
    type YjsEditorSlotProps,
    useClientService,
    useConfigStore,
    useExtensionRegistry,
    useMessages,
    useModals,
    useResourcesStore,
    useRouter,
    useThemeStore,
    useYjsCollaborators,
    useYjsSession,
} from "@opencloud-eu/web-pkg";
import { Debouncer } from "@tanstack/pacer";
import {
    computed,
    effectScope,
    getCurrentInstance,
    markRaw,
    nextTick,
    onUnmounted,
    ref,
    shallowReactive,
    shallowRef,
    watch,
    watchEffect,
} from "vue";
import { useGettext } from "vue3-gettext";

import fileIconUrl from "../assets/icon.svg?url&no-inline";
import type { TypstDiagnostic } from "./diagnostics.ts";
import { canUseLocalFonts, createFontLoader } from "./fonts.ts";
import PdfPreview from "./PdfPreview.vue";
import { fromVirtual, parentPath, projectFor, toVirtual } from "./project.ts";
import SaveControls from "./SaveControls.vue";
import SourceEditor from "./SourceEditor.vue";
import { typstYjsAdapter } from "./yjs";

const { $gettext } = useGettext();

const props = defineProps<
    YjsEditorSlotProps & {
        isDirty: boolean;
        onSave: AppWrapperSlotHandlers["onSave"];
    }
>();
const emit = defineEmits<{
    "register:onSaveCallback": [callback: (content: unknown) => void];
}>();
const app = getCurrentInstance()!.appContext.app;
const { webdav } = useClientService();
const { dispatchModal } = useModals();
const { showMessage } = useMessages();
const router = useRouter();
const resourcesStore = useResourcesStore();
const readOnlyLaunch = router.currentRoute.value.query.viewMode === "read";
const mobileLayout = window.matchMedia("(max-width: 760px)");
const isMobile = ref(mobileLayout.matches);
function updateMobileLayout(event: MediaQueryListEvent) {
    isMobile.value = event.matches;
}
mobileLayout.addEventListener("change", updateMobileLayout);
const theme = useThemeStore();
const project = projectFor(props.resource.path);
const main = ref(project.main);
const mainDeleted = ref(false);
const rootDirectory = project.root || "/";
const folders = shallowReactive(new Map<string, { resource: Resource; children: Resource[] }>());
const expanded = shallowReactive(new Set<string>());
const entryFolder = computed(() => folders.get(rootDirectory)?.resource);
const files = computed(() => {
    const rows: { file: Resource; depth: number }[] = [];
    function append(path: string, depth: number) {
        for (const file of folders.get(path)?.children ?? []) {
            rows.push({ file, depth });
            if (file.isFolder && expanded.has(file.path)) append(file.path, depth + 1);
        }
    }
    append(rootDirectory, 0);
    return rows;
});
const fileError = ref("");
const busy = ref(false);
const revision = ref(0);
const projectFontCache = new Map<string, { etag: string; bytes: ArrayBuffer }>();
const warnedFonts = new Set<string>();
const fontsAvailable = canUseLocalFonts();
const fontLoader = createFontLoader();
const localFontsEnabled = ref(false);
const existingFontPermission = fontsAvailable
    ? navigator.permissions
          .query({ name: "local-fonts" as PermissionName })
          .then(async (permission) => {
              if (permission.state === "granted")
                  localFontsEnabled.value = await fontLoader.enableLocalFonts();
          })
          .catch(() => {})
    : undefined;

async function enableLocalFonts() {
    localFontsEnabled.value = await fontLoader.enableLocalFonts();
    if (localFontsEnabled.value) revision.value++;
    else showMessage({ title: $gettext("System fonts are unavailable."), status: "warning" });
}

interface Draft {
    resource: Resource;
    text: string;
    saved: string;
    readOnly: boolean;
}

const drafts = ref(
    new Map<string, Draft>([
        [
            project.main,
            {
                resource: props.resource,
                text: props.currentContent,
                saved: props.currentContent,
                readOnly: props.isReadOnly || readOnlyLaunch,
            },
        ],
    ]),
);
const activePath = ref(project.main);
const active = computed(() => drafts.value.get(activePath.value));
const entryDraft = computed(() => drafts.value.get(main.value));
const sharedText = computed(() => props.ydoc?.getText("source") ?? null);
const secondarySessions = shallowReactive(
    new Map<
        string,
        {
            scope: ReturnType<typeof effectScope>;
            session: ReturnType<typeof useYjsSession>;
        }
    >(),
);
const activeSession = computed(
    () => secondarySessions.get(active.value?.resource.id ?? "")?.session,
);
const activeSharedText = computed(() =>
    activePath.value === main.value
        ? sharedText.value
        : (activeSession.value?.ydoc.value?.getText("source") ?? null),
);
const activeAwareness = computed(() =>
    activePath.value === main.value
        ? props.awareness
        : (activeSession.value?.awareness.value ?? null),
);
const activeStatus = computed(() =>
    activePath.value === main.value ? props.yjsStatus : activeSession.value?.status.value,
);
const entryReadOnly = computed(() => props.isReadOnly || readOnlyLaunch);
const entryDirty = computed(
    () =>
        !entryReadOnly.value &&
        !!entryDraft.value &&
        (props.isDirty || entryDraft.value.text !== entryDraft.value.saved),
);

const collaborators = ref<ReturnType<typeof useYjsCollaborators>["value"]>([]);
const showCollaborators = computed(
    () => activeStatus.value === "connected" && collaborators.value.some(({ isSelf }) => !isSelf),
);
const participantList = ref<HTMLDivElement>();

async function focusParticipants() {
    await nextTick();
    participantList.value?.focus({ preventScroll: true });
}

watchEffect((onCleanup) => {
    const scope = effectScope();
    scope.run(() => {
        const people = useYjsCollaborators(activeAwareness.value);
        watch(
            people,
            (list) => {
                collaborators.value = list;
            },
            { immediate: true },
        );
    });
    onCleanup(() => scope.stop());
});

watch(
    sharedText,
    (source, _, onCleanup) => {
        const doc = source?.doc;
        if (!source || !doc) return;
        function syncDraft() {
            const draft = entryDraft.value;
            if (!draft || !doc) return;
            const text = typstYjsAdapter.serialize(doc);
            if (draft.text === text) return;
            draft.text = text;
            revision.value++;
        }
        doc.on("afterTransaction", syncDraft);
        syncDraft();
        onCleanup(() => doc.off("afterTransaction", syncDraft));
    },
    { immediate: true },
);

emit("register:onSaveCallback", (content) => {
    if (entryDraft.value && typeof content === "string") entryDraft.value.saved = content;
});

const editorFile = computed(() => {
    const draft = active.value;
    if (activeSession.value && !activeSession.value.isReady.value) return;
    return (
        draft && {
            id: draft.resource.id,
            name: draft.resource.name ?? activePath.value,
            text: draft.text,
            readOnly:
                activePath.value === main.value
                    ? entryReadOnly.value
                    : draft.readOnly || !!activeSession.value?.isLockedForReload.value,
        }
    );
});
const hasLocalChanges = computed(() =>
    [...drafts.value].some(([path, draft]) => path !== main.value && draft.text !== draft.saved),
);
const hasChanges = computed(() => entryDirty.value || hasLocalChanges.value);

function beforeUnload(event: BeforeUnloadEvent) {
    if (hasLocalChanges.value) event.preventDefault();
}
window.addEventListener("beforeunload", beforeUnload);
const removeGuard = router.beforeEach((to, from) => {
    if (to.fullPath !== from.fullPath && hasLocalChanges.value) {
        return window.confirm($gettext("Leave Typst and discard unsaved changes?"));
    }
});

function canUploadTo(resource?: Resource) {
    if (readOnlyLaunch) return false;
    return resource?.canUpload?.({}) ?? hasPermission(resource, DavPermission.FileUpdateable);
}

function hasPermission(resource: Resource | undefined, ...permissions: string[]) {
    return permissions.some((permission) => resource?.permissions?.includes(permission));
}

function canOpen(resource: Resource) {
    return (
        resource.isFolder ||
        resource.mimeType?.startsWith("text/") ||
        /\.(typ|txt|md|csv|tsv|json|ya?ml|toml|bib|xml|svg|html|css)$/i.test(resource.name ?? "")
    );
}

async function list(path = rootDirectory) {
    if (project.main === "/") return;
    const { resource, children = [] } = await webdav.listFiles(props.space, { path });
    folders.set(path, {
        resource,
        children: [...children].sort(
            (left, right) =>
                Number(!!right.isFolder) - Number(!!left.isFolder) ||
                (left.name ?? "").localeCompare(right.name ?? ""),
        ),
    });
}

async function fileAction(action: () => Promise<void>) {
    if (busy.value) return;
    busy.value = true;
    fileError.value = "";
    try {
        await action();
    } catch (reason) {
        fileError.value = describe(reason);
    } finally {
        busy.value = false;
    }
}

async function readDraft(resource: Resource) {
    const { body, headers } = await webdav.getFileContents(
        props.space,
        { path: resource.path },
        { responseType: "arraybuffer", noCache: true },
    );
    const text = new TextDecoder("utf-8", { fatal: true }).decode(body);
    if (text.includes("\0")) throw new Error($gettext("This file is not editable as UTF-8 text."));
    return { text, etag: headers?.["OC-ETag"] || headers?.ETag };
}

function startFileSession(draft: Draft) {
    const scope = effectScope(true);
    const session = scope.run(() =>
        app.runWithContext(() =>
            useYjsSession({
                resource: () => draft.resource,
                currentContent: () => draft.saved,
                enabled: true,
                isReadOnly: () => draft.readOnly,
                adapter: typstYjsAdapter,
                documentPrefix: "typst",
                onContentChange: (text) => {
                    if (draft.text === text) return;
                    draft.text = text;
                    revision.value++;
                },
                onServerContentChange: (text) => {
                    draft.saved = text;
                },
                onEtagChange: (etag) => {
                    draft.resource = { ...draft.resource, etag };
                },
                hasUnsavedChanges: () => draft.text !== draft.saved,
                onConflict: () => {
                    fileError.value = $gettext(
                        "This file changed outside the collaboration session: %{name}",
                        {
                            name: draft.resource.name ?? draft.resource.path,
                        },
                    );
                },
            }),
        ),
    )!;
    scope.run(() => {
        watch(session.error, (error) => {
            if (error) showMessage({ title: error.message, status: "warning" });
        });
        watch(
            session.ydoc,
            (doc, _, onCleanup) => {
                if (!doc) return;
                function sync() {
                    if (!doc) return;
                    const text = typstYjsAdapter.serialize(doc);
                    if (text === draft.text) return;
                    draft.text = text;
                    revision.value++;
                }
                doc.on("afterTransaction", sync);
                if (session.isReady.value) sync();
                onCleanup(() => doc.off("afterTransaction", sync));
            },
            { immediate: true },
        );
    });
    secondarySessions.set(draft.resource.id, { scope, session });
}

async function selectFile(resource: Resource) {
    if (resource.isFolder) {
        if (!expanded.delete(resource.path)) {
            await list(resource.path);
            expanded.add(resource.path);
        }
        return;
    }
    const path = resource.path;
    if (!drafts.value.has(path)) {
        const { text, etag } = await readDraft(resource);
        drafts.value.set(path, {
            resource: { ...resource, etag: etag || resource.etag },
            text,
            saved: text,
            readOnly:
                readOnlyLaunch ||
                !hasPermission(resource, DavPermission.Updateable, DavPermission.FileUpdateable),
        });
        startFileSession(drafts.value.get(path)!);
    }
    activePath.value = path;
    if (isMobile.value) {
        showFiles.value = false;
        showPreview.value = false;
    }
}

function openFile(resource: Resource) {
    return fileAction(() => selectFile(resource));
}

function updateDraft(text: string) {
    if (!active.value || active.value.readOnly || active.value.text === text) return;
    active.value.text = text;
    revision.value++;
}

async function saveDraft(path: string, draft: Draft) {
    if (path === main.value) {
        if (entryDirty.value) await props.onSave();
        return;
    }
    const session = secondarySessions.get(draft.resource.id)?.session;
    session?.flushContent();
    if (draft.readOnly || draft.text === draft.saved) return;
    if (session?.isLockedForReload.value) {
        showMessage({
            title: $gettext("Could not save %{name}. Reload is required.", {
                name: draft.resource.name ?? path,
            }),
            status: "warning",
        });
        return;
    }
    const etag = draft.resource.etag;
    if (!etag) throw new Error($gettext("OpenCloud did not provide a version tag for this file."));

    async function write(content: string, previousEntityTag: string) {
        const updated = await webdav.putFileContents(props.space, {
            path,
            content,
            previousEntityTag,
            overwrite: true,
        });
        draft.saved = content;
        draft.resource = { ...draft.resource, etag: updated.etag };
    }

    if (session?.isConflicted.value) {
        throw new Error(
            $gettext("This file changed outside the collaboration session: %{name}", {
                name: path,
            }),
        );
    }
    const text = draft.text;
    session?.beginSave();
    try {
        await write(text, etag);
    } catch (reason) {
        const failure = reason as { statusCode?: number };
        if (!session || ![409, 412].includes(failure.statusCode ?? 0)) throw reason;
        const fresh = await readDraft(draft.resource);
        if (!fresh.etag) throw reason;
        if (fresh.text === text) {
            session.adoptEtag(fresh.etag);
            draft.saved = text;
            return;
        }
        if (fresh.text === draft.saved) {
            session.adoptEtag(fresh.etag);
        } else if (!(await session.wasWrittenByRoom(fresh.etag))) {
            session.markConflicted();
            throw reason;
        }
        const merged = session.serializeMerged();
        if (merged === null) throw reason;
        await write(merged, fresh.etag);
    }
}

function save() {
    return fileAction(async () => {
        if (active.value) await saveDraft(activePath.value, active.value);
    });
}

function saveAll() {
    if (!hasChanges.value) return;
    return fileAction(async () => {
        const errors: string[] = [];
        await Promise.all(
            [...drafts.value].map(async ([path, draft]) => {
                try {
                    await saveDraft(path, draft);
                } catch (reason) {
                    errors.push(`${draft.resource.name ?? path}: ${describe(reason)}`);
                }
            }),
        );
        if (errors.length) throw new Error(errors.join("\n"));
    });
}

const config = useConfigStore();
const autosave = ref(!!config.options.editor?.autosaveEnabled);
const autosaveInterval = config.options.editor?.autosaveInterval || 120;
const menuActions: ActionExtension[] = (
    [
        {
            name: "typst-save",
            icon: "save",
            label: () => $gettext("Save"),
            handler: save,
            isDisabled: () =>
                busy.value ||
                (activePath.value === main.value
                    ? !entryDirty.value
                    : !active.value ||
                      active.value.readOnly ||
                      active.value.text === active.value.saved),
        },
        {
            name: "typst-save-all",
            icon: "save-3",
            label: () => $gettext("Save All"),
            handler: saveAll,
            isDisabled: () => busy.value || !hasChanges.value,
        },
        {
            name: "typst-download-pdf",
            icon: "file-pdf",
            label: () => $gettext("Download PDF"),
            handler: downloadPdf,
            isDisabled: () => !canDownloadPdf.value,
        },
        {
            name: "typst-live-preview",
            icon: "external-link",
            label: () => $gettext("Open live preview"),
            handler: openLivePreview,
            isDisabled: () => mainDeleted.value,
        },
        {
            name: "typst-save-pdf",
            icon: "save",
            label: () => $gettext("Save PDF"),
            handler: savePdf,
            isDisabled: () =>
                busy.value || !canDownloadPdf.value || !canUploadTo(entryFolder.value),
        },
    ] satisfies Omit<ActionExtension["action"], "isVisible">[]
).map((action) => ({
    id: "opencloud-typst." + action.name.slice("typst-".length),
    type: "action",
    extensionPointIds: ["global.files.context-actions"],
    action: {
        ...action,
        category: "secondary",
        isVisible: (options?: FileActionOptions) =>
            options?.space?.id === props.space.id &&
            options.resources?.length === 1 &&
            options.resources[0].id === props.resource.id &&
            router.currentRoute.value.name === "typst",
    },
}));
const unregisterSaveControls = useExtensionRegistry().registerExtensions(
    ref([
        {
            id: "opencloud-typst.editor.save-controls",
            type: "customComponent",
            extensionPointIds: ["app.runtime.header.left"],
            content: markRaw(SaveControls),
            componentProps: () => ({
                autosave: autosave.value,
                interval: autosaveInterval,
                canSaveAll: !busy.value && hasChanges.value,
                onSaveAll: saveAll,
                onToggleAutosave: () => {
                    autosave.value = !autosave.value;
                },
            }),
        },
        ...menuActions,
    ]),
);

watch(
    autosave,
    (enabled, _, onCleanup) => {
        if (!enabled) return;
        const interval = setInterval(() => void saveAll(), autosaveInterval * 1000);
        onCleanup(() => clearInterval(interval));
    },
    { immediate: true },
);

function upload(event: Event) {
    const input = event.target as HTMLInputElement;
    const selected = Array.from(input.files ?? []);
    input.value = "";
    const target = uploadTarget;
    uploadTarget = undefined;
    return fileAction(async () => {
        if (!target || !canUploadTo(target) || !selected.length) return;
        const names = new Set<string>();
        const duplicates = new Set<string>();
        for (const file of selected) {
            if (names.has(file.name)) duplicates.add(file.name);
            names.add(file.name);
        }
        if (duplicates.size) {
            throw new Error(
                $gettext("Duplicate file names: %{names}", { names: [...duplicates].join(", ") }),
            );
        }
        const errors: string[] = [];
        await Promise.all(
            selected.map(async (file) => {
                try {
                    await webdav.putFileContents(props.space, {
                        path: target.path.replace(/\/$/, "") + "/" + file.name,
                        content: await file.arrayBuffer(),
                        overwrite: false,
                    });
                    revision.value++;
                } catch (reason) {
                    errors.push(`${file.name}: ${describe(reason)}`);
                }
            }),
        );
        await refreshFolder(target.path);
        if (errors.length) throw new Error(errors.join("\n"));
    });
}

function validName(name: string) {
    if (
        name === "." ||
        name === ".." ||
        name.includes("/") ||
        name.includes("\\") ||
        Array.from(name).some((character) => character.charCodeAt(0) < 32)
    ) {
        throw new Error($gettext("Enter a valid file name."));
    }
}

function canCreateFolderIn(resource?: Resource) {
    if (readOnlyLaunch) return false;
    return resource?.canCreate?.() ?? hasPermission(resource, DavPermission.FolderCreateable);
}

async function refreshFolder(path: string) {
    await list(path);
    if (path !== rootDirectory) expanded.add(path);
}

function createItem(target: Resource, isFolder: boolean) {
    if (busy.value || !(isFolder ? canCreateFolderIn(target) : canUploadTo(target))) return;
    const name = window
        .prompt(
            isFolder ? $gettext("Folder name") : $gettext("File name"),
            isFolder ? "" : "untitled.typ",
        )
        ?.trim();
    if (!name) return;
    return fileAction(async () => {
        validName(name);
        const path = target.path.replace(/\/$/, "") + "/" + name;
        if (isFolder) {
            await webdav.createFolder(props.space, { path });
            await refreshFolder(target.path);
            return;
        }
        const resource = await webdav.putFileContents(props.space, {
            path,
            content: "",
            overwrite: false,
        });
        revision.value++;
        await refreshFolder(target.path);
        if (canOpen(resource)) await selectFile(resource);
    });
}

function forgetFolder(path: string) {
    for (const key of folders.keys()) {
        if (key === path || key.startsWith(path + "/")) {
            folders.delete(key);
            expanded.delete(key);
        }
    }
}

function rename(resource: Resource) {
    const name = window.prompt($gettext("New name"), resource.name)?.trim();
    if (!name || name === resource.name) return;
    return fileAction(async () => {
        validName(name);
        if (resource.path === main.value && !/\.typ$/i.test(name)) {
            throw new Error($gettext("The entry point must keep its .typ extension."));
        }
        const path = parentPath(resource.path) + "/" + name;
        await webdav.moveFiles(
            props.space,
            { path: resource.path },
            props.space,
            { path },
            { overwrite: false },
        );
        for (const [oldPath, draft] of drafts.value) {
            if (oldPath !== resource.path && !oldPath.startsWith(resource.path + "/")) continue;
            const newPath = path + oldPath.slice(resource.path.length);
            drafts.value.delete(oldPath);
            draft.resource = {
                ...draft.resource,
                path: newPath,
                ...(oldPath === resource.path && { name }),
            };
            drafts.value.set(newPath, draft);
            if (activePath.value === oldPath) activePath.value = newPath;
        }
        if (main.value === resource.path) {
            main.value = path;
            resourcesStore.upsertResource(await webdav.getFileInfo(props.space, { path }));
        }
        revision.value++;
        const wasExpanded = expanded.has(resource.path);
        if (resource.isFolder) forgetFolder(resource.path);
        await list(parentPath(resource.path) || "/");
        if (wasExpanded) {
            await list(path);
            expanded.add(path);
        }
    });
}

function remove(resource: Resource) {
    const affected = [...drafts.value.keys()].filter(
        (path) => path === resource.path || path.startsWith(resource.path + "/"),
    );
    const dirty = affected.some((path) => {
        const draft = drafts.value.get(path);
        return draft?.text !== draft?.saved;
    });
    const name = resource.name ?? resource.path;
    const confirmation = dirty
        ? $gettext("Delete %{name}? Unsaved changes in this selection will be lost.", { name })
        : $gettext("Delete %{name}?", { name });
    if (!window.confirm(confirmation)) return;
    return fileAction(async () => {
        await webdav.deleteFile(props.space, { path: resource.path });
        for (const path of affected) {
            const id = drafts.value.get(path)?.resource.id;
            if (id) {
                secondarySessions.get(id)?.scope.stop();
                secondarySessions.delete(id);
            }
            drafts.value.delete(path);
        }
        if (affected.includes(activePath.value)) activePath.value = "";
        if (resource.path === main.value) {
            mainDeleted.value = true;
            cancel();
            setPdf();
        }
        revision.value++;
        if (resource.isFolder) forgetFolder(resource.path);
        await list(parentPath(resource.path) || "/");
    });
}

const pdf = shallowRef<Uint8Array<ArrayBuffer>>();
const pdfUrl = ref("");
const entry = ref("");
const error = ref("");
const diagnostics = shallowRef<TypstDiagnostic[]>([]);
const checkedRevision = ref(-1);
const showFiles = ref(!isMobile.value);
const showPreview = ref(!isMobile.value);
const previewVisible = computed(() => showPreview.value && !(isMobile.value && showFiles.value));

function togglePreview() {
    showPreview.value = !previewVisible.value;
    if (isMobile.value) showFiles.value = false;
}

const uploadInput = ref<HTMLInputElement>();
const menuTarget = shallowRef<{ resource: Resource; root: boolean }>();
type MenuAnchor =
    | HTMLElement
    | { getBoundingClientRect: () => DOMRect; contextElement: HTMLElement };
const fileMenu = ref<{
    show: (options: { anchorElement: MenuAnchor }) => Promise<void>;
    hide: () => void;
}>();
let uploadTarget: Resource | undefined;

function canRename(resource: Resource) {
    if (readOnlyLaunch) return false;
    return resource.canRename?.() ?? hasPermission(resource, DavPermission.Renameable);
}
function canDelete(resource: Resource) {
    if (readOnlyLaunch) return false;
    return resource.canBeDeleted?.() ?? hasPermission(resource, DavPermission.Deletable);
}
function hasFolderActions(resource?: Resource) {
    return !!resource && (canUploadTo(resource) || canCreateFolderIn(resource));
}
function hasItemActions(resource: Resource) {
    return (
        canRename(resource) ||
        canDelete(resource) ||
        (resource.isFolder && hasFolderActions(resource))
    );
}

async function openItemMenu(event: MouseEvent, resource?: Resource, root = false) {
    if (busy.value || !resource || !(root ? hasFolderActions(resource) : hasItemActions(resource)))
        return;
    event.preventDefault();
    const element = event.currentTarget as HTMLElement;
    const anchorElement =
        event.type === "contextmenu" && (event.clientX || event.clientY)
            ? {
                  getBoundingClientRect: () => new DOMRect(event.clientX, event.clientY, 0, 0),
                  contextElement: element,
              }
            : element;
    menuTarget.value = { resource, root };
    await nextTick();
    await fileMenu.value?.show({ anchorElement });
}

function pickUpload(target: Resource) {
    uploadTarget = target;
    uploadInput.value?.click();
}

const visibleDiagnostics = computed(() =>
    checkedRevision.value === revision.value ? diagnostics.value : [],
);
const editorDiagnostics = computed(() =>
    visibleDiagnostics.value.filter(
        (item) => !item.package && item.path === toVirtual(project.root, activePath.value),
    ),
);
const filesWithErrors = computed(
    () =>
        new Set(
            visibleDiagnostics.value
                .filter((item) => !item.package && item.path && item.severity === "error")
                .map((item) => item.path),
        ),
);
const building = ref(false);
const compiledRevision = ref(-1);
const exportName = computed(
    () =>
        (entry.value.split("/").pop() || props.resource.name || "document").replace(/\.typ$/i, "") +
        ".pdf",
);
const outdated = computed(() => pdf.value && compiledRevision.value !== revision.value);
const canDownloadPdf = computed(
    () => !!pdfUrl.value && !outdated.value && !building.value && !error.value,
);

function downloadPdf() {
    if (!canDownloadPdf.value) return;
    const link = document.createElement("a");
    link.href = pdfUrl.value;
    link.download = exportName.value;
    link.click();
}

function savePdf() {
    if (busy.value || !canDownloadPdf.value || !canUploadTo(entryFolder.value)) return;
    const entryPath = main.value;
    const parent = parentPath(entryPath);
    const defaultName = exportName.value;
    dispatchModal({
        title: $gettext("Save PDF"),
        confirmText: $gettext("Save"),
        hasInput: true,
        inputLabel: $gettext("File name"),
        inputRequiredMark: true,
        inputValue: defaultName,
        inputSelectionRange: [0, defaultName.length - 4],
        onInput: (value, setError) => {
            try {
                if (!value.trim()) throw new Error($gettext("Enter a file name."));
                validName(value.trim());
                setError("");
            } catch (reason) {
                setError(describe(reason));
            }
        },
        onConfirm: (value: string) =>
            fileAction(async () => {
                const bytes = pdf.value;
                if (!bytes || !canDownloadPdf.value || main.value !== entryPath) {
                    throw new Error($gettext("Wait for the PDF preview to finish updating."));
                }
                const name = value.trim();
                if (!name) throw new Error($gettext("Enter a file name."));
                validName(name);
                const filename = /\.pdf$/i.test(name) ? name : name + ".pdf";
                await webdav.putFileContents(props.space, {
                    path: parent + "/" + filename,
                    content: bytes.slice().buffer,
                    overwrite: false,
                    headers: { "Content-Type": "application/pdf" },
                });
                showMessage({ title: $gettext("Saved %{name}", { name: filename }) });
                await list(parent || "/");
            }),
    });
}

let previewWindow: Window | null = null;
let previewWindowTimer: ReturnType<typeof setInterval> | undefined;

function publishPreview() {
    if (pdf.value && previewWindow && !previewWindow.closed) {
        previewWindow.postMessage(
            { type: "typst:preview-pdf", pdf: pdf.value },
            window.location.origin,
        );
    }
}

function previewReady(event: MessageEvent) {
    if (
        event.origin === window.location.origin &&
        event.source === previewWindow &&
        event.data?.type === "typst:preview-ready"
    )
        publishPreview();
}

function closeLivePreview() {
    if (previewWindow && !previewWindow.closed) {
        previewWindow.postMessage({ type: "typst:preview-closed" }, window.location.origin);
    }
    previewWindow = null;
    clearInterval(previewWindowTimer);
}

function openLivePreview() {
    if (mainDeleted.value) return;
    if (previewWindow && !previewWindow.closed) {
        previewWindow.focus();
        return;
    }

    const { href } = router.resolve({ name: "typst-live-preview" });
    previewWindow = window.open(href, "_blank");
    if (!previewWindow) {
        showMessage({
            title: $gettext("The browser blocked the live preview tab."),
            status: "warning",
        });
        return;
    }
    clearInterval(previewWindowTimer);
    previewWindowTimer = setInterval(() => {
        if (previewWindow?.closed) closeLivePreview();
    }, 1000);
    if (!previewVisible.value && compiledRevision.value !== revision.value)
        previewDebouncer.maybeExecute();
}

window.addEventListener("message", previewReady);
window.addEventListener("pagehide", closeLivePreview);

let worker: Worker | undefined;
let run: AbortController | undefined;
const previewDebouncer = new Debouncer(
    () => {
        void preview();
    },
    { wait: 200 },
);
let timer: ReturnType<typeof setTimeout> | undefined;

function cancel() {
    run?.abort();
    worker?.terminate();
    clearTimeout(timer);
    building.value = false;
}

function setPdf(next?: Uint8Array<ArrayBuffer>) {
    const current = pdf.value;
    if (
        next &&
        current &&
        next.length === current.length &&
        next.every((byte, index) => byte === current[index])
    )
        return;
    if (pdfUrl.value) URL.revokeObjectURL(pdfUrl.value);
    pdf.value = next;
    pdfUrl.value = next ? URL.createObjectURL(new Blob([next], { type: "application/pdf" })) : "";
    publishPreview();
}

function isUnavailable(reason: unknown) {
    const failure = reason as { status?: number; response?: { status?: number } };
    return [403, 404].includes(failure?.response?.status ?? failure?.status ?? 0);
}

function describe(reason: unknown) {
    return reason instanceof Error ? reason.message : String(reason);
}

async function preview() {
    if (mainDeleted.value) return;
    previewDebouncer.cancel();
    cancel();
    const diagnosticsOnly = !previewVisible.value && (!previewWindow || previewWindow.closed);
    const controller = new AbortController();
    const { signal } = controller;
    run = controller;
    building.value = !diagnosticsOnly;
    if (!diagnosticsOnly) error.value = "";
    const { resource, space } = props;
    const entryPath = main.value;
    const compiledAt = revision.value;
    const draftSources = new Map([...drafts.value].map(([path, draft]) => [path, draft.text]));

    function fail(message: string) {
        if (signal.aborted) return;
        if (!diagnosticsOnly && compiledAt === revision.value) error.value = message;
        cancel();
    }
    timer = setTimeout(
        () => fail($gettext("The Typst preview timed out. Try compiling again.")),
        60_000,
    );

    try {
        const seenFonts = new Set<string>();
        async function read(path: string) {
            const { body } = await webdav.getFileContents(
                space,
                { path },
                { responseType: "arraybuffer", noCache: true, signal },
            );
            if (!(body instanceof ArrayBuffer))
                throw new Error($gettext("Invalid WebDAV response for %{path}", { path }));
            return body;
        }

        async function readFonts(path: string): Promise<ArrayBuffer[]> {
            const { children = [] } = await webdav.listFiles(space, { path }, { signal });
            const fonts = await Promise.all(
                children.map(async (child) => {
                    if (child.isFolder) return readFonts(child.path);
                    if (/\.(otf|ttf|ttc|otc)$/i.test(child.name ?? "")) {
                        seenFonts.add(child.path);
                        const cached = projectFontCache.get(child.path);
                        if (child.etag && cached?.etag === child.etag) return [cached.bytes];
                        const bytes = await read(child.path);
                        if (child.etag && !signal.aborted) {
                            projectFontCache.set(child.path, { etag: child.etag, bytes });
                        }
                        return [bytes];
                    }
                    return [];
                }),
            );
            return fonts.flat();
        }

        let fonts: ArrayBuffer[] = [];
        if (project.main !== "/") {
            const fontsPath = project.root + "/fonts";
            try {
                if ((await webdav.getFileInfo(space, { path: fontsPath }, { signal })).isFolder) {
                    fonts = await readFonts(fontsPath);
                }
            } catch (reason) {
                if (!isUnavailable(reason)) throw reason;
            }
        }
        if (!signal.aborted) {
            for (const path of projectFontCache.keys()) {
                if (!seenFonts.has(path)) projectFontCache.delete(path);
            }
        }

        await existingFontPermission;
        if (signal.aborted) return;
        const compiler = new Worker(new URL("./compiler.worker.ts", import.meta.url), {
            type: "module",
        });
        worker = compiler;
        const initial = await fontLoader.initial(fonts.length > 0);
        if (signal.aborted) return;
        compiler.onerror = (event) =>
            fail(event.message || $gettext("Could not start the Typst compiler."));
        compiler.onmessage = async ({ data }) => {
            if (signal.aborted) return;
            if (data.type === "read") {
                const reply = { type: "file", id: data.id };
                const path = fromVirtual(project.root, data.path);
                try {
                    const source = path && draftSources.get(path);
                    const bytes =
                        typeof source === "string"
                            ? new TextEncoder().encode(source).buffer
                            : path && project.main !== "/"
                              ? await read(path)
                              : undefined;
                    if (!signal.aborted)
                        compiler.postMessage({ ...reply, bytes }, bytes ? [bytes] : []);
                } catch (reason) {
                    if (signal.aborted) return;
                    compiler.postMessage(
                        isUnavailable(reason)
                            ? reply
                            : {
                                  ...reply,
                                  error: $gettext("Could not read %{path}: %{reason}", {
                                      path: path ?? data.path,
                                      reason: describe(reason),
                                  }),
                              },
                    );
                }
                return;
            }
            if (data.type === "error") {
                fail(data.error);
                return;
            }
            if (data.type === "fonts") {
                try {
                    const families = data.families as string[];
                    const loaded = await Promise.all(families.map(fontLoader.load));
                    if (!signal.aborted) {
                        const missing = families.filter((family, index) => {
                            if (loaded[index].length) {
                                warnedFonts.delete(family);
                                return false;
                            }
                            if (warnedFonts.has(family)) return false;
                            warnedFonts.add(family);
                            return true;
                        });
                        if (missing.length)
                            showMessage({
                                title: $gettext("Could not load fonts: %{names}", {
                                    names: missing.join(", "),
                                }),
                                status: "warning",
                            });
                    }
                    if (!signal.aborted)
                        compiler.postMessage({ type: "fonts", id: data.id, fonts: loaded.flat() });
                } catch (reason) {
                    fail(describe(reason));
                }
                return;
            }
            if (compiledAt !== revision.value) {
                cancel();
                return;
            }
            if (data.type === "provisional") {
                compiledRevision.value = -1;
                setPdf(data.pdf);
                return;
            }
            diagnostics.value = data.diagnostics ?? [];
            checkedRevision.value = compiledAt;
            entry.value = entryPath === "/" ? (resource.name ?? "document.typ") : entryPath;
            if (data.pdf) {
                setPdf(data.pdf);
                compiledRevision.value = compiledAt;
            } else if (!diagnosticsOnly) {
                error.value = "Typst could not compile this document.";
            }
            cancel();
        };
        compiler.postMessage(
            {
                type: "compile",
                main: toVirtual(project.root, entryPath),
                opened: toVirtual(project.root, entryPath),
                source: draftSources.get(entryPath) ?? "",
                fonts: [...fonts, ...initial.fonts],
                pendingFonts: initial.pending,
                diagnosticsOnly,
            },
            [],
        );
    } catch (reason) {
        fail(describe(reason));
    }
}

watch(revision, () => previewDebouncer.maybeExecute());
watch(previewVisible, (visible) => {
    if (previewWindow && !previewWindow.closed) return;
    previewDebouncer.cancel();
    cancel();
    if (
        visible
            ? compiledRevision.value !== revision.value
            : checkedRevision.value !== revision.value
    ) {
        previewDebouncer.maybeExecute();
    }
});

void fileAction(() => list());
void preview();

onUnmounted(() => {
    for (const { scope } of secondarySessions.values()) scope.stop();
    mobileLayout.removeEventListener("change", updateMobileLayout);
    previewDebouncer.cancel();
    unregisterSaveControls();
    window.removeEventListener("message", previewReady);
    window.removeEventListener("pagehide", closeLivePreview);
    closeLivePreview();
    removeGuard();
    window.removeEventListener("beforeunload", beforeUnload);
    cancel();
    setPdf();
});
</script>

<template>
    <section class="typst-app" :aria-label="$gettext('Typst editor')">
        <div class="typst-toolbar" role="group" :aria-label="$gettext('Editor controls')">
            <div class="typst-controls">
                <OcButton
                    appearance="raw"
                    class="typst-icon"
                    :aria-label="$gettext('Project files')"
                    :title="$gettext('Project files')"
                    :aria-pressed="showFiles"
                    @click="showFiles = !showFiles"
                >
                    <OcIcon name="folder-open" fill-type="line" size="small" />
                </OcButton>
                <template v-if="showCollaborators">
                    <OcButton
                        id="typst-participants-toggle"
                        appearance="raw"
                        class="typst-icon typst-collaborators"
                        :aria-label="
                            $gettext('Participants (%{count})', { count: collaborators.length })
                        "
                        :title="$gettext('Participants')"
                    >
                        <OcIcon name="group" fill-type="line" size="small" />
                        {{ collaborators.length }}
                    </OcButton>
                    <OcDrop
                        toggle="#typst-participants-toggle"
                        teleport="body"
                        :is-menu="false"
                        enforce-drop-on-mobile
                        popup-type="dialog"
                        @show-drop="focusParticipants"
                    >
                        <div
                            ref="participantList"
                            role="dialog"
                            :aria-label="$gettext('Participants')"
                            tabindex="-1"
                        >
                            <ul class="typst-participants">
                                <li v-for="person in collaborators" :key="person.id">
                                    <span
                                        class="typst-participant-color"
                                        :style="{ backgroundColor: person.color }"
                                        aria-hidden="true"
                                    />
                                    <span
                                        >{{ person.name || $gettext("Unknown participant")
                                        }}{{ person.isSelf ? " " + $gettext("(you)") : "" }}</span
                                    >
                                </li>
                            </ul>
                        </div>
                    </OcDrop>
                </template>
                <span v-else-if="activeStatus === 'connecting'" role="status">{{
                    $gettext("Connecting collaboration…")
                }}</span>
                <span v-else-if="activeStatus === 'disconnected'" role="status">{{
                    $gettext("Collaboration disconnected")
                }}</span>
            </div>
            <div class="typst-controls">
                <OcButton
                    v-if="fontsAvailable && !localFontsEnabled"
                    appearance="raw"
                    class="typst-icon"
                    :aria-label="$gettext('Use system fonts')"
                    :title="$gettext('Use system fonts')"
                    @click="enableLocalFonts"
                >
                    <OcIcon name="font-size" fill-type="line" size="small" />
                </OcButton>
                <OcButton
                    appearance="raw"
                    class="typst-icon"
                    :aria-label="$gettext('PDF preview')"
                    :title="$gettext('PDF preview')"
                    :aria-pressed="previewVisible"
                    @click="togglePreview"
                >
                    <OcIcon name="file-text" fill-type="line" size="small" />
                </OcButton>
                <OcButton
                    appearance="raw"
                    class="typst-icon"
                    :aria-label="$gettext('Open live preview')"
                    :title="$gettext('Open live preview')"
                    :disabled="mainDeleted"
                    @click="openLivePreview"
                >
                    <OcIcon name="external-link" fill-type="line" size="small" />
                </OcButton>
                <OcButton
                    appearance="raw"
                    class="typst-icon"
                    :aria-label="$gettext('Compile preview')"
                    :title="error || $gettext('Compile preview')"
                    :disabled="mainDeleted || building || !previewVisible"
                    @click="preview()"
                >
                    <OcIcon
                        :name="error ? 'error-warning' : 'refresh'"
                        fill-type="line"
                        size="small"
                    />
                </OcButton>
            </div>
        </div>

        <p v-if="fileError" role="alert" class="typst-file-error">{{ fileError }}</p>
        <div
            class="typst-panes"
            :class="{ 'with-files': showFiles, 'with-preview': previewVisible }"
        >
            <aside v-show="showFiles" class="typst-files" :aria-label="$gettext('Project files')">
                <div class="typst-pane-header">
                    <strong :title="rootDirectory">{{
                        rootDirectory.split("/").filter(Boolean).at(-1) ?? $gettext("Files")
                    }}</strong>
                    <OcButton
                        v-if="hasFolderActions(entryFolder)"
                        appearance="raw"
                        class="typst-icon"
                        :aria-label="$gettext('Folder actions')"
                        :title="$gettext('Project root actions')"
                        aria-haspopup="menu"
                        :disabled="busy"
                        @click="openItemMenu($event, entryFolder, true)"
                    >
                        <OcIcon name="more-2" size="small" />
                    </OcButton>
                    <input
                        ref="uploadInput"
                        type="file"
                        multiple
                        hidden
                        :disabled="busy"
                        @change="upload"
                    />
                </div>
                <p v-if="project.main === '/'" class="typst-file-error">
                    {{ $gettext("This share contains a single file.") }}
                </p>
                <ul>
                    <li
                        v-for="{ file, depth } in files"
                        :key="file.id"
                        :class="{ active: file.path === activePath }"
                        @contextmenu="openItemMenu($event, file)"
                    >
                        <button
                            type="button"
                            class="typst-file-name"
                            :class="{
                                'has-error': filesWithErrors.has(
                                    toVirtual(project.root, file.path),
                                ),
                            }"
                            :disabled="busy || !canOpen(file)"
                            :aria-current="file.path === activePath ? 'true' : undefined"
                            :aria-expanded="file.isFolder ? expanded.has(file.path) : undefined"
                            :style="{ paddingInlineStart: `calc(0.35rem + ${depth} * 0.75rem)` }"
                            :title="file.name"
                            @click="openFile(file)"
                        >
                            <OcIcon
                                v-if="file.isFolder"
                                :name="expanded.has(file.path) ? 'arrow-down-s' : 'arrow-right-s'"
                                fill-type="line"
                                size="small"
                            />
                            <span v-else class="typst-tree-spacer" aria-hidden="true" />
                            <OcIcon
                                v-if="!file.isFolder && /\.typ$/i.test(file.name ?? '')"
                                :icon="{ src: fileIconUrl }"
                                size="small"
                            />
                            <OcIcon
                                v-else
                                :name="
                                    file.isFolder
                                        ? expanded.has(file.path)
                                            ? 'folder-open'
                                            : 'folder'
                                        : 'file-text'
                                "
                                fill-type="line"
                                size="small"
                            />
                            <span class="typst-entry-name"
                                >{{ file.name
                                }}<template v-if="file.path === main">
                                    {{ $gettext("(entry)") }}</template
                                ></span
                            >
                            <span
                                v-if="drafts.get(file.path)?.text !== drafts.get(file.path)?.saved"
                                :aria-label="$gettext('Unsaved changes')"
                                >•</span
                            >
                        </button>
                        <div v-if="hasItemActions(file)" class="typst-row-actions">
                            <OcButton
                                appearance="raw"
                                class="typst-icon"
                                :disabled="busy"
                                :aria-label="
                                    $gettext('Actions for %{name}', {
                                        name: file.name ?? file.path,
                                    })
                                "
                                :title="$gettext('File actions')"
                                aria-haspopup="menu"
                                @click="openItemMenu($event, file)"
                            >
                                <OcIcon name="more-2" size="small" />
                            </OcButton>
                        </div>
                    </li>
                </ul>
            </aside>
            <section class="typst-editor-pane" :aria-label="$gettext('Source')">
                <SourceEditor
                    :file="editorFile"
                    :diagnostics="editorDiagnostics"
                    :dark="theme.currentTheme.isDark"
                    :shared-text="activeSharedText"
                    :awareness="activeAwareness"
                    @change="updateDraft"
                    @save="saveAll"
                />
            </section>
            <section
                v-show="previewVisible"
                class="typst-preview"
                :aria-label="$gettext('Typst preview')"
                :aria-busy="building"
            >
                <div class="typst-preview-content">
                    <p v-if="mainDeleted" role="status">
                        {{
                            $gettext(
                                "The entry point was deleted. Open another Typst file from OpenCloud to start a new project.",
                            )
                        }}
                    </p>
                    <PdfPreview v-if="pdf" :pdf="pdf" />
                </div>
            </section>
        </div>
        <OcDrop
            ref="fileMenu"
            mode="manual"
            teleport="body"
            popup-type="menu"
            padding-size="small"
            close-on-click
            enforce-drop-on-mobile
        >
            <div
                v-if="menuTarget"
                class="typst-item-menu"
                role="menu"
                :aria-label="menuTarget.resource.name ?? $gettext('File actions')"
            >
                <template v-if="menuTarget.root || menuTarget.resource.isFolder">
                    <OcButton
                        v-if="canUploadTo(menuTarget.resource)"
                        appearance="raw"
                        role="menuitem"
                        @click="createItem(menuTarget.resource, false)"
                    >
                        <OcIcon name="file-add" fill-type="line" size="small" />
                        {{ $gettext("New file") }}
                    </OcButton>
                    <OcButton
                        v-if="canCreateFolderIn(menuTarget.resource)"
                        appearance="raw"
                        role="menuitem"
                        @click="createItem(menuTarget.resource, true)"
                    >
                        <OcIcon name="folder-add" fill-type="line" size="small" />
                        {{ $gettext("New folder") }}
                    </OcButton>
                    <OcButton
                        v-if="canUploadTo(menuTarget.resource)"
                        appearance="raw"
                        role="menuitem"
                        @click="pickUpload(menuTarget.resource)"
                    >
                        <OcIcon name="upload-2" fill-type="line" size="small" />
                        {{ $gettext("Upload files") }}
                    </OcButton>
                    <hr
                        v-if="
                            !menuTarget.root &&
                            hasFolderActions(menuTarget.resource) &&
                            (canRename(menuTarget.resource) || canDelete(menuTarget.resource))
                        "
                        role="separator"
                    />
                </template>
                <template v-if="!menuTarget.root">
                    <OcButton
                        v-if="canRename(menuTarget.resource)"
                        appearance="raw"
                        role="menuitem"
                        @click="rename(menuTarget.resource)"
                    >
                        <OcIcon name="edit-2" fill-type="line" size="small" />
                        {{ $gettext("Rename") }}
                    </OcButton>
                    <OcButton
                        v-if="canDelete(menuTarget.resource)"
                        appearance="raw"
                        role="menuitem"
                        @click="remove(menuTarget.resource)"
                    >
                        <OcIcon name="delete-bin" fill-type="line" size="small" />
                        {{ $gettext("Delete") }}
                    </OcButton>
                </template>
            </div>
        </OcDrop>
    </section>
</template>

<style scoped>
/* The wrapper's single-file Save shares this header with Typst's Save All. */
:global(body:has(.typst-app) #app-save-action) {
    display: none;
}
.typst-app {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    overflow: hidden;
    color: var(--oc-role-on-surface);
    background: var(--oc-role-surface);
    border: 1px solid var(--oc-role-outline-variant);
    border-radius: 0.625rem;
}
.typst-toolbar,
.typst-pane-header {
    display: flex;
    align-items: center;
    min-height: 2.5rem;
    padding: 0.25rem 0.75rem;
    gap: 0.5rem;
    border-bottom: 1px solid var(--oc-role-outline-variant);
}
.typst-toolbar {
    display: grid;
    grid-template-columns: 1fr auto;
}
.typst-controls,
.typst-row-actions {
    display: flex;
    align-items: center;
    gap: 0.15rem;
}
.typst-controls:last-child {
    justify-content: end;
}
.typst-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: none;
    width: 2rem;
    height: 2rem;
    border: 0;
    border-radius: 0.3rem;
    color: inherit;
    text-decoration: none;
}
.typst-icon:hover:not(:disabled),
.typst-icon[aria-pressed="true"],
.typst-collaborators[aria-expanded="true"] {
    background: var(--oc-role-secondary-container);
}
.typst-icon.typst-collaborators {
    width: auto;
    padding-inline: 0.35rem;
    gap: 0.25rem;
}
.typst-participants {
    list-style: none;
    margin: 0;
    padding: 0;
}
.typst-participants li {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding-block: 0.25rem;
    overflow-wrap: anywhere;
}
.typst-participant-color {
    flex: 0 0 0.65rem;
    height: 0.65rem;
    border-radius: 50%;
}
.typst-pane-header strong,
.typst-entry-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
.typst-panes {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr);
    flex: 1;
    min-height: 0;
}
.typst-panes.with-files {
    grid-template-columns: 13.5rem minmax(0, 1fr);
}
.typst-panes.with-preview {
    grid-template-columns: repeat(2, minmax(0, 1fr));
}
.typst-panes.with-files.with-preview {
    grid-template-columns: 13.5rem repeat(2, minmax(0, 1fr));
}
.typst-files,
.typst-preview,
.typst-editor-pane {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
}
.typst-files {
    border-inline-end: 1px solid var(--oc-role-outline-variant);
}
.typst-editor-pane :deep(.source-editor) {
    flex: 1;
}
.typst-preview {
    border-inline-start: 1px solid var(--oc-role-outline-variant);
    background: var(--oc-role-surface-container-low);
}
.typst-pane-header {
    flex: none;
    font-size: 0.85rem;
    background: var(--oc-role-surface);
}
.typst-pane-header strong {
    flex: 1;
}
.typst-item-menu {
    display: flex;
    flex-direction: column;
    min-width: 9rem;
}
.typst-item-menu > :deep(button) {
    justify-content: start;
    gap: 0.45rem;
    padding: 0.4rem;
}
.typst-item-menu hr {
    margin: 0.25rem 0;
    border: 0;
    border-top: 1px solid var(--oc-role-outline-variant);
}
.typst-files ul {
    list-style: none;
    overflow: auto;
    margin: 0;
    padding: 0.4rem;
}
.typst-files li {
    display: flex;
    align-items: center;
    gap: 0.15rem;
    border-radius: 0.3rem;
    min-height: 2.2rem;
}
.typst-files li.active {
    background: var(--oc-role-secondary-container);
}
.typst-files li:not(.active):hover {
    background: var(--oc-role-surface-container-low);
}
.typst-file-name {
    display: flex;
    flex: 1;
    align-items: center;
    gap: 0.45rem;
    min-width: 0;
    padding: 0.35rem 0.45rem;
    text-align: start;
    border: 0;
    background: none;
    color: inherit;
}
.typst-tree-spacer {
    flex: none;
    width: 1rem;
}
.typst-row-actions .typst-icon {
    width: 1.6rem;
    height: 1.75rem;
}
@media (hover: hover) {
    .typst-row-actions {
        opacity: 0;
    }
    .typst-files li:hover .typst-row-actions,
    .typst-files li:focus-within .typst-row-actions {
        opacity: 1;
    }
}
.typst-preview-content {
    flex: 1;
    min-height: 0;
    overflow: auto;
    overflow-anchor: none;
}
.typst-file-error {
    margin: 0.5rem;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
}
.typst-file-name.has-error {
    color: var(--oc-role-error);
}
.typst-file-name.has-error .typst-entry-name {
    text-decoration: underline wavy;
}
@media (max-width: 760px) {
    .typst-panes.with-files,
    .typst-panes.with-preview,
    .typst-panes.with-files.with-preview {
        grid-template-columns: minmax(0, 1fr);
    }
    .typst-panes.with-files .typst-editor-pane,
    .typst-panes.with-preview .typst-editor-pane {
        display: none;
    }
    .typst-files,
    .typst-preview {
        border-inline: 0;
    }
}
</style>
