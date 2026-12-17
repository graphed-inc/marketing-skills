<script setup lang="ts">
import { computed } from "vue";
import { asRows, displayValue, humanize, type SeoRow } from "../utils/seo-data";

const props = defineProps<{
  data: SeoRow;
  primary?: string[];
  emptyMessages?: Record<string, string>;
}>();
const entries = computed(() =>
  Object.entries(props.data).filter(
    ([key, value]) =>
      key !== "usage" &&
      value !== null &&
      (!props.primary || props.primary.includes(key)),
  ),
);
const scalars = computed(() =>
  entries.value.filter(([, value]) => typeof value !== "object"),
);
const details = computed(() =>
  entries.value
    .filter(([, value]) => typeof value === "object")
    .map(([key, value]) => {
      const rows = asRows(value);
      if (rows.length) return { key, rows };
      if (value && typeof value === "object" && !Array.isArray(value)) {
        return {
          key,
          rows: Object.entries(value).map(([metric, value]) => ({
            metric: humanize(metric),
            value: displayValue(value),
          })),
        };
      }
      return {
        key,
        rows: Array.isArray(value)
          ? value.map((value) => ({ value: displayValue(value) }))
          : [],
      };
    }),
);
</script>

<template>
  <div v-if="entries.length" class="space-y-5">
    <SeoTable
      v-if="scalars.length"
      title="Summary"
      :rows="scalars.map(([key, value]) => ({ metric: humanize(key), value }))"
    />
    <SeoTable
      v-for="detail in details"
      :key="detail.key"
      :title="humanize(detail.key)"
      :rows="detail.rows"
      :empty="emptyMessages?.[detail.key]"
    />
  </div>
</template>
