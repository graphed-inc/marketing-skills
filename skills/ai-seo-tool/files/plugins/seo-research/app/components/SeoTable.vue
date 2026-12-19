<script setup lang="ts">
import { computed, h } from "vue";
import type { RouteLocationRaw } from "vue-router";
import { displayValue, humanize, type SeoRow } from "../utils/seo-data";
import SeoArticleLink from "./SeoArticleLink.vue";

const props = defineProps<{
  title: string;
  rows: SeoRow[];
  fields?: string[];
  empty?: string;
  skeletonRows?: number;
  /** Adds a "Write article" link for each row this returns a page for. */
  article?: (row: SeoRow) => RouteLocationRaw | undefined;
}>();
const dataColumns = computed(() =>
  (props.fields ?? [...new Set(props.rows.flatMap(Object.keys))]).map(
    (key) => ({
      id: key,
      header: humanize(key),
      accessorFn: (row: SeoRow) => displayValue(row[key]),
      meta: { class: { td: "whitespace-normal break-words max-w-sm" } },
    }),
  ),
);
const columns = computed(() => {
  const { article } = props;
  if (!article) return dataColumns.value;
  return [
    ...dataColumns.value,
    {
      id: "article",
      header: "Article",
      cell: ({ row: { original } }: { row: { original: SeoRow } }) => {
        const to = article(original);
        return to
          ? h(SeoArticleLink, {
              to,
              keyword: displayValue(original.keyword ?? original.query),
            })
          : null;
      },
      meta: { class: { td: "w-px text-right" } },
    },
  ];
});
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
