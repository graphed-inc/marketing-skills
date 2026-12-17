<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { MAX_IMPORT_ROWS } from "../../model-shared";
import { parseCsv } from "../../template-shared";

const props = defineProps<{ names: string[]; busy?: boolean }>();
const emit = defineEmits<{
  submit: [csv: string, mapping: Record<string, string>];
}>();
const csv = ref("");
const mapping = ref<Record<string, string>>({});
const parsed = computed(() => {
  try {
    return { rows: parseCsv(csv.value), error: "" };
  } catch (cause) {
    return {
      rows: [],
      error: cause instanceof Error ? cause.message : "Invalid CSV.",
    };
  }
});
const headers = computed(() => parsed.value.rows[0] ?? []);
const rowCount = computed(() => Math.max(0, parsed.value.rows.length - 1));
watch(
  () => JSON.stringify(headers.value),
  () => {
    mapping.value = Object.fromEntries(
      headers.value.map((name, index) => [
        String(index),
        props.names.find(
          (match) => match.toLowerCase() === name.trim().toLowerCase(),
        ) ?? name.trim(),
      ]),
    );
  },
);
async function loadCsv(event: Event) {
  if (!(event.target instanceof HTMLInputElement)) return;
  const file = event.target.files?.[0];
  if (file) csv.value = await file.text();
}
</script>

<template>
  <form class="space-y-5" @submit.prevent="emit('submit', csv, mapping)">
    <label class="block space-y-1">
      <span class="text-sm font-medium">CSV file</span>
      <input
        class="block w-full text-sm text-muted"
        type="file"
        accept=".csv,text/csv"
        @change="loadCsv"
      />
    </label>
    <label class="block space-y-1">
      <span class="text-sm font-medium">CSV text</span>
      <UTextarea
        v-model="csv"
        class="w-full font-mono"
        :rows="5"
        placeholder="First name,Last name,Domain"
      />
    </label>
    <p
      v-if="parsed.error || rowCount > MAX_IMPORT_ROWS"
      class="text-sm text-error"
      role="alert"
    >
      {{ parsed.error || `Import up to ${MAX_IMPORT_ROWS} rows at a time.` }}
    </p>
    <fieldset v-if="headers.length" class="space-y-2">
      <legend class="mb-2 font-semibold">Map CSV fields</legend>
      <label
        v-for="(header, index) in headers"
        :key="index"
        class="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-center gap-3 text-sm"
      >
        <span class="truncate">{{ header || `Column ${index + 1}` }}</span>
        <UInput
          v-model="mapping[String(index)]"
          :aria-label="`Map ${header || index + 1}`"
          placeholder="Leave blank to skip"
          maxlength="120"
        />
      </label>
    </fieldset>
    <UButton
      type="submit"
      :loading="busy"
      :disabled="
        !rowCount || rowCount > MAX_IMPORT_ROWS || Boolean(parsed.error)
      "
      >
Import rows<span v-if="rowCount"> ({{ rowCount }})</span>
</UButton
    >
  </form>
</template>
