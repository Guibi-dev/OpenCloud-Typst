<script setup lang="ts">
import { TextLayer } from "pdfjs-dist";
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import { onMounted, onUnmounted, ref, shallowRef, watch } from "vue";
import { useGettext } from "vue3-gettext";

const { $gettext } = useGettext();

type Destination = NonNullable<Awaited<ReturnType<PDFDocumentProxy["getDestination"]>>>;
interface PageLink {
    href?: string;
    destination?: string | Destination;
    style: { left: string; top: string; width: string; height: string };
}

const props = defineProps<{ sheet: PDFPageProxy; width: number; ratio: number }>();
const emit = defineEmits<{ follow: [destination?: string | Destination] }>();
const pageElement = ref<HTMLDivElement>();
const canvas = ref<HTMLCanvasElement>();
const text = ref<HTMLDivElement>();
const visible = ref(false);
const painted = ref(false);
const pageLinks = shallowRef<PageLink[]>([]);

let observer: IntersectionObserver | undefined;
onMounted(() => {
    if (!pageElement.value) return;
    const root = pageElement.value.closest(".typst-pdf-scroll");
    observer = new IntersectionObserver(
        ([entry]) => {
            if (!root || root.getClientRects().length) visible.value = entry.isIntersecting;
        },
        { root, rootMargin: "600px" },
    );
    observer.observe(pageElement.value);
});
onUnmounted(() => observer?.disconnect());

function linkOverlay(
    annotations: Awaited<ReturnType<PDFPageProxy["getAnnotations"]>>,
    viewport: ReturnType<PDFPageProxy["getViewport"]>,
): PageLink[] {
    return annotations.flatMap(({ subtype, url, dest, rect }) => {
        if (
            subtype !== "Link" ||
            !Array.isArray(rect) ||
            rect.length !== 4 ||
            !rect.every(Number.isFinite)
        )
            return [];
        const href = typeof url === "string" && /^(https?:|mailto:)/i.test(url) ? url : undefined;
        const destination = typeof dest === "string" || Array.isArray(dest) ? dest : undefined;
        if (!href && !destination) return [];
        const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(
            rect as [number, number, number, number],
        );
        return [
            {
                href,
                destination,
                style: {
                    left: Math.min(x1, x2) + "px",
                    top: Math.min(y1, y2) + "px",
                    width: Math.abs(x2 - x1) + "px",
                    height: Math.abs(y2 - y1) + "px",
                },
            },
        ];
    });
}

watch(
    [() => props.sheet, canvas, text, () => props.width, visible],
    async ([sheet, target, textTarget, width, inView], _, onCleanup) => {
        if (!target || !textTarget || !width) return;
        if (!inView) {
            target.width = 0;
            target.height = 0;
            textTarget.replaceChildren();
            pageLinks.value = [];
            painted.value = false;
            return;
        }
        let active = true;
        let render: ReturnType<PDFPageProxy["render"]> | undefined;
        let textLayer: TextLayer | undefined;
        onCleanup(() => {
            active = false;
            render?.cancel();
            textLayer?.cancel();
        });
        try {
            const unscaled = sheet.getViewport({ scale: 1 });
            const viewport = sheet.getViewport({ scale: width / unscaled.width });
            const density = Math.min(window.devicePixelRatio || 1, 2);
            const staging = window.document.createElement("canvas");
            staging.width = Math.ceil(viewport.width * density);
            staging.height = Math.ceil(viewport.height * density);
            const stagingText = window.document.createElement("div");
            stagingText.className = "textLayer";
            stagingText.style.setProperty(
                "--total-scale-factor",
                String(viewport.scale * unscaled.userUnit),
            );
            textLayer = new TextLayer({
                textContentSource: sheet.streamTextContent(),
                container: stagingText,
                viewport,
            });
            render = sheet.render({
                canvas: staging,
                viewport,
                transform: [density, 0, 0, density, 0, 0],
            });
            const [annotations] = await Promise.all([
                sheet.getAnnotations(),
                textLayer.render(),
                render.promise,
            ]);
            if (!active) return;
            const context = target.getContext("2d");
            if (!context) throw new Error($gettext("Could not draw the PDF page."));
            target.width = staging.width;
            target.height = staging.height;
            context.drawImage(staging, 0, 0);
            textTarget.replaceChildren(stagingText);
            pageLinks.value = linkOverlay(annotations, viewport);
            painted.value = true;
        } catch (reason) {
            if (active) console.warn("Unable to render PDF page", reason);
        }
    },
    { flush: "post" },
);
</script>

<template>
    <div
        ref="pageElement"
        class="typst-pdf-page"
        :data-pdf-page="sheet.pageNumber"
        :style="{ width: width + 'px', aspectRatio: ratio }"
    >
        <canvas
            ref="canvas"
            v-show="painted"
            role="img"
            :aria-label="$gettext('PDF page %{page}', { page: sheet.pageNumber })"
        />
        <div ref="text" />
        <template v-for="(link, index) in pageLinks" :key="index">
            <a
                v-if="link.href"
                class="typst-pdf-link"
                :style="link.style"
                :href="link.href"
                :title="link.href"
                :aria-label="link.href"
                target="_blank"
                rel="noopener noreferrer"
            />
            <button
                v-else
                type="button"
                class="typst-pdf-link"
                :style="link.style"
                :aria-label="$gettext('Go to section in PDF')"
                @click="emit('follow', link.destination)"
            />
        </template>
    </div>
</template>

<style scoped>
.typst-pdf-page {
    position: relative;
    margin: 0 auto 0.75rem;
    background: white;
    box-shadow: 0 1px 5px color-mix(in srgb, var(--oc-role-shadow) 13%, transparent);
}
canvas {
    position: absolute;
    inset: 0;
    display: block;
    width: 100%;
    height: 100%;
}
.typst-pdf-link {
    position: absolute;
    z-index: 2;
    border: 0;
    background: transparent;
    cursor: pointer;
}
.typst-pdf-link:hover {
    background: color-mix(in srgb, var(--oc-role-primary) 13%, transparent);
}
:deep(.textLayer) {
    --min-font-size: 1;
    --scale-round-x: 1px;
    --scale-round-y: 1px;
    position: absolute;
    inset: 0;
    line-height: 1;
    text-align: initial;
    text-size-adjust: none;
    overflow: clip;
    user-select: text;
}
:deep(.textLayer :is(span, br)) {
    position: absolute;
    color: transparent;
    white-space: pre;
    cursor: text;
    transform-origin: 0 0;
    font-size: calc(var(--total-scale-factor) * var(--min-font-size) * var(--font-height));
    transform: rotate(var(--rotate, 0deg)) scaleX(var(--scale-x, 1))
        scale(calc(1 / var(--min-font-size)));
}
:deep(.textLayer .markedContent) {
    display: contents;
}
:deep(.textLayer ::selection) {
    background: color-mix(in srgb, var(--oc-role-primary) 35%, transparent);
}
</style>
