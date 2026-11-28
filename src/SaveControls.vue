<script setup lang="ts">
defineProps<{ canSaveAll: boolean; autosave: boolean; interval: number }>();
defineEmits<{ saveAll: []; toggleAutosave: [] }>();
</script>

<template>
    <div class="typst-save-controls" role="group" :aria-label="$gettext('Typst saving')">
        <OcButton
            appearance="raw-inverse"
            color-role="chrome"
            class="typst-save-icon"
            :aria-label="$gettext('Autosave')"
            :aria-pressed="autosave"
            :title="
                autosave
                    ? $gettext('Autosave every %{seconds} seconds', { seconds: interval })
                    : $gettext('Autosave off')
            "
            @click="$emit('toggleAutosave')"
        >
            <OcIcon name="refresh" fill-type="line" />
        </OcButton>
        <OcButton
            appearance="raw-inverse"
            color-role="chrome"
            class="typst-save-icon"
            :aria-label="$gettext('Save All')"
            :title="$gettext('Save All (Ctrl/Cmd+S)')"
            :disabled="!canSaveAll"
            @click="$emit('saveAll')"
        >
            <OcIcon name="save" fill-type="line" />
        </OcButton>
    </div>
</template>

<style scoped>
.typst-save-controls {
    display: flex;
    align-items: center;
    gap: 0.125rem;
}
.typst-save-icon {
    width: 1.75rem;
    height: 1.75rem;
    padding: 0.25rem;
}
.typst-save-icon[aria-pressed="false"] {
    opacity: 0.5;
}
</style>
