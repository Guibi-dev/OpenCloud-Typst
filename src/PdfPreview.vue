<script setup lang="ts">
import { GlobalWorkerOptions, getDocument } from "pdfjs-dist";
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import pdfWorker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from "vue";

import PdfPage from "./PdfPage.vue";

GlobalWorkerOptions.workerSrc = pdfWorker;

type Destination = NonNullable<Awaited<ReturnType<PDFDocumentProxy["getDestination"]>>>;
const props = defineProps<{ pdf: Uint8Array<ArrayBuffer> }>();
const document = shallowRef<PDFDocumentProxy>();
const viewer = ref<HTMLDivElement>();
const scrollPane = ref<HTMLDivElement>();
const pages = shallowRef<{ sheet: PDFPageProxy; ratio: number }[]>([]);
const zoom = ref(100);
const availableWidth = ref(0);
const error = ref("");
let displayedDestroy: (() => void) | undefined;

let observer: ResizeObserver | undefined;
onMounted(() => {
    if (!viewer.value) return;
    observer = new ResizeObserver(([entry]) => {
        if (entry.contentRect.width > 0) availableWidth.value = Math.floor(entry.contentRect.width);
    });
    observer.observe(viewer.value);
});
onUnmounted(() => {
    observer?.disconnect();
    displayedDestroy?.();
});

watch(
    () => props.pdf,
    async (bytes, _, onCleanup) => {
        error.value = "";
        const task = getDocument({ data: bytes.slice(), useWasm: false });
        const destroy = () => void task.destroy().catch(() => {});
        let active = true;
        onCleanup(() => {
            active = false;
            if (displayedDestroy !== destroy) destroy();
        });

        try {
            const pdf = await task.promise;
            const nextPages = await Promise.all(
                Array.from({ length: pdf.numPages }, async (_, index) => {
                    const sheet = await pdf.getPage(index + 1);
                    const { width, height } = sheet.getViewport({ scale: 1 });
                    return { sheet, ratio: width / height };
                }),
            );
            if (!active) return;
            const scroll = scrollPane.value;
            const top = scroll?.scrollTop ?? 0;
            const left = scroll?.scrollLeft ?? 0;
            const previousDestroy = displayedDestroy;
            displayedDestroy = destroy;
            document.value = pdf;
            pages.value = nextPages;
            await nextTick();
            previousDestroy?.();
            if (scroll && active) {
                scroll.scrollTop = top;
                scroll.scrollLeft = left;
            }
        } catch (reason) {
            destroy();
            if (active) error.value = String(reason);
        }
    },
    { immediate: true },
);

async function follow(destination?: string | Destination) {
    const pdf = document.value;
    if (!destination || !pdf) return;
    try {
        const target =
            typeof destination === "string" ? await pdf.getDestination(destination) : destination;
        if (!target) return;
        const index = typeof target[0] === "number" ? target[0] : await pdf.getPageIndex(target[0]);
        if (pdf === document.value && index >= 0 && index < pdf.numPages) {
            const element = viewer.value?.querySelector(`[data-pdf-page="${index + 1}"]`);
            const scroll = scrollPane.value;
            if (element && scroll) {
                scroll.scrollTop +=
                    element.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 36;
            }
        }
    } catch {
        // A malformed PDF destination should not interrupt the preview.
    }
}
</script>

<template>
    <div class="typst-pdf-frame">
        <div ref="scrollPane" class="typst-pdf-scroll">
            <div ref="viewer" class="typst-pdf-viewer">
                <p v-if="!pages.length" role="status">
                    {{ error ? $gettext("PDF preview unavailable") : $gettext("Rendering PDF…") }}
                </p>
                <PdfPage
                    v-for="{ sheet, ratio } in pages"
                    :key="sheet.pageNumber"
                    :sheet="sheet"
                    :ratio="ratio"
                    :width="(availableWidth * zoom) / 100"
                    @follow="follow"
                />
            </div>
        </div>
        <div v-if="pages.length" class="typst-pdf-dock">
            <nav class="typst-pdf-controls" :aria-label="$gettext('PDF controls')">
                <OcButton
                    appearance="raw"
                    :aria-label="$gettext('Zoom out')"
                    :title="$gettext('Zoom out')"
                    :disabled="zoom === 50"
                    @click="zoom -= 25"
                >
                    <OcIcon name="zoom-out" fill-type="line" size="small" />
                </OcButton>
                <OcButton
                    appearance="raw"
                    :aria-label="$gettext('Fit to width')"
                    :title="$gettext('Fit to width')"
                    @click="zoom = 100"
                >
                    {{ zoom }}%
                </OcButton>
                <OcButton
                    appearance="raw"
                    :aria-label="$gettext('Zoom in')"
                    :title="$gettext('Zoom in')"
                    :disabled="zoom === 250"
                    @click="zoom += 25"
                >
                    <OcIcon name="zoom-in" fill-type="line" size="small" />
                </OcButton>
            </nav>
        </div>
    </div>
</template>

<style scoped>
.typst-pdf-frame {
    position: relative;
    height: 100%;
}
.typst-pdf-scroll {
    height: 100%;
    overflow: auto;
    overflow-anchor: none;
    padding: 1rem 1rem 3.5rem;
}
.typst-pdf-viewer {
    width: 100%;
}
.typst-pdf-dock {
    position: absolute;
    inset-block-end: 0.75rem;
    inset-inline-end: 0.75rem;
    z-index: 3;
}
.typst-pdf-controls {
    display: flex;
    pointer-events: auto;
    align-items: center;
    justify-content: center;
    gap: 0.4rem;
    width: fit-content;
    padding: 0.15rem 0.35rem;
    border: 1px solid var(--oc-role-outline-variant);
    border-radius: 0.5rem;
    background: var(--oc-role-surface);
    box-shadow: 0 2px 8px color-mix(in srgb, var(--oc-role-shadow) 13%, transparent);
}
</style>
