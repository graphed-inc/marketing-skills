<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { EnResult } from "../composables/useEnQuery";

const props = defineProps<{
  sources: EnResult<"presets">["sources"];
  demo?: boolean;
  busy?: boolean;
}>();
const emit = defineEmits<{
  estimate: [source: string, input: Record<string, string>];
  changed: [];
}>();
const selected = ref("getleads_people");
const values = ref<Record<string, string>>({});
const source = computed(() =>
  props.sources.find(({ id }) => id === selected.value),
);
watch(
  source,
  (next) => {
    values.value = Object.fromEntries(
      (next?.inputs ?? []).map((input) => [
        input.key,
        props.demo && ["limit", "perPage", "max"].includes(input.key)
          ? "10"
          : (input.default ?? ""),
      ]),
    );
  },
  { immediate: true },
);
watch(values, () => emit("changed"), { deep: true });
</script>

<template>
  <form
    class="space-y-4"
    @submit.prevent="emit('estimate', selected, { ...values })"
  >
    <label class="block space-y-1 text-sm">
      <span>Lead provider</span>
      <select
        v-model="selected"
        class="block w-full rounded-lg border border-ink/15 bg-paper p-2"
      >
        <option v-for="item in sources" :key="item.id" :value="item.id">
          {{ item.name }}
        </option>
      </select>
    </label>
    <div class="grid gap-3 sm:grid-cols-2">
      <label
        v-for="field in source?.inputs"
        :key="field.key"
        class="block space-y-1 text-sm"
      >
        <span>{{
          field.key === "domains" ? "Website or domains" : field.label
        }}</span>
        <UInput v-model="values[field.key]" class="w-full" />
      </label>
    </div>
    <UButton
      type="submit"
      color="neutral"
      variant="outline"
      :loading="busy"
      :disabled="!source"
      >
Estimate lead search
</UButton
    >
  </form>
</template>
