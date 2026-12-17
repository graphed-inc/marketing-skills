<script setup lang="ts">
import { computed, ref } from "vue";
import type { z } from "zod";
import type { sourceSelection } from "../../inputs";
import { setupSelection } from "../../setup";

defineProps<{ projectId: string }>();
const model = defineModel<string>({ required: true });

const selection = computed({
  get() {
    try {
      return setupSelection(model.value);
    } catch {
      return undefined;
    }
  },
  set(selection) {
    model.value = selection ? JSON.stringify(selection) : "";
  },
});
type Imported = Exclude<z.output<typeof sourceSelection>, { source: "manual" }>;
const imported = computed<Imported | undefined>({
  get() {
    const value = selection.value;
    return value?.source === "manual" ? undefined : value;
  },
  set(value) {
    selection.value = value;
  },
});
const useSource = ref(Boolean(imported.value));
const manual = ref(
  selection.value?.source === "manual"
    ? (selection.value.keywords[0] ?? "")
    : "",
);

function changeMode(event: Event) {
  if (!(event.target instanceof HTMLInputElement)) return;
  useSource.value = event.target.checked;
  if (useSource.value) selection.value = undefined;
  else saveManual();
}

function saveManual() {
  selection.value = manual.value.trim()
    ? { source: "manual", keywords: [manual.value] }
    : undefined;
}

function typeKeyword(event: Event) {
  if (!(event.target instanceof HTMLInputElement)) return;
  manual.value = event.target.value;
  saveManual();
}
</script>

<template>
  <div class="space-y-3">
    <label v-if="!useSource" class="grid max-w-lg gap-1 text-sm font-medium">
      Keyword
      <input
        :value="manual"
        type="text"
        maxlength="200"
        placeholder="e.g. best beans for cold brew"
        class="w-full rounded-lg border border-ink/15 bg-paper px-3 py-2"
        @input="typeKeyword"
      />
    </label>
    <SwKeywordPicker
      v-else
      v-model="imported"
      :project-id="projectId"
      :maximum="5"
    />
    <label class="flex items-center gap-2 text-sm">
      <input :checked="useSource" type="checkbox" @change="changeMode" />
      Choose from a keyword list or shortlist
    </label>
  </div>
</template>
