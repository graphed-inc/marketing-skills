<script setup lang="ts">
import { computed } from "vue";
import { displayValue, humanize, type SeoRow } from "../utils/seo-data";

const props = defineProps<{
  title: string;
  rows: SeoRow[];
  fields?: string[];
  empty?: string;
  skeletonRows?: number;
}>();
const columns = computed(() =>
  (props.fields ?? [...new Set(props.rows.flatMap(Object.keys))]).map(
    (key) => ({
      id: key,
      header: humanize(key),
      accessorFn: (row: SeoRow) => displayValue(row[key]),
      meta: { class: { td: "whitespace-normal break-words max-w-sm" } },
    }),
  ),
);
</script>

<template>
  <GFrame>
    <h2 class="px-5 pt-5 text-lg font-semibold">{{ title }}</h2>
    <SkeletonTable
      v-if="skeletonRows !== undefined"
      :columns="columns"
      :rows="skeletonRows"
    />
    <GEmptyState
      v-else-if="!rows.length"
      :title="empty ?? 'No results for this project'"
      description=""
    />
    <DataTable
      v-else
      :data="rows"
      :columns="columns"
    />
  </GFrame>
</template>
