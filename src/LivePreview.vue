<script setup lang="ts">
import { onMounted, onUnmounted, ref, shallowRef } from "vue";

import PdfPreview from "./PdfPreview.vue";

const pdf = shallowRef<Uint8Array<ArrayBuffer>>();
const connected = ref(!!window.opener);

function receive(event: MessageEvent) {
    if (event.origin !== window.location.origin || event.source !== window.opener) return;
    if (event.data?.type === "typst:preview-closed") connected.value = false;
    if (event.data?.type === "typst:preview-pdf" && event.data.pdf instanceof Uint8Array) {
        pdf.value = event.data.pdf as Uint8Array<ArrayBuffer>;
    }
}

onMounted(() => {
    window.addEventListener("message", receive);
    window.opener?.postMessage({ type: "typst:preview-ready" }, window.location.origin);
});
onUnmounted(() => window.removeEventListener("message", receive));
</script>

<template>
    <main class="typst-live-preview" :aria-label="$gettext('Live PDF preview')">
        <p v-if="!connected" role="status">
            {{ $gettext("Open the live preview from the Typst editor.") }}
        </p>
        <p v-else-if="!pdf" role="status">
            {{ $gettext("Waiting for the editor to compile the PDF…") }}
        </p>
        <div v-if="pdf" class="typst-live-pdf">
            <PdfPreview :pdf="pdf" />
        </div>
    </main>
</template>

<style scoped>
.typst-live-preview {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    background: var(--oc-role-surface-container-low);
}
.typst-live-preview > p {
    padding: 0.75rem 1rem;
}
.typst-live-pdf {
    flex: 1;
    min-height: 0;
}
</style>
