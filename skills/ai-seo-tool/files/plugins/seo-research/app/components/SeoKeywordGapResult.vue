<script setup lang="ts">
import { computed, ref } from "vue";
import { useArticleLink } from "../composables/useArticleLink";
import { keywordGapReport } from "../utils/keyword-gap-report";
import { asRows, displayValue, type SeoRow } from "../utils/seo-data";

const props = defineProps<{
  data: SeoRow;
  title?: string;
  topics?: string;
  /** Adds "Write article" links when the App has an Articles page. */
  projectId?: string;
  /** The report shown, so its links still work after a newer one is saved. */
  runId?: string;
}>();
const articleLink = useArticleLink();
const sort = ref<"volume" | "kd">("volume");
const showNoise = ref(false);
const sorts: { label: string; value: typeof sort.value }[] = [
  { label: "Search volume (highest first)", value: "volume" },
  { label: "Keyword difficulty (lowest first)", value: "kd" },
];
const report = computed(() =>
  keywordGapReport(props.data, sort.value, showNoise.value, props.topics),
);
const rows = computed(() =>
  report.value.rows.map((row) => ({
    ...row,
    article:
      props.projectId === undefined
        ? undefined
        : articleLink?.({
            projectId: props.projectId,
            keyword: row.keyword,
            source: "shortlist",
            runId: props.runId,
            evidence: {
              volume: row.volume,
              kd: row.kd,
              position: row.yourPosition,
            },
          }),
  })),
);
</script>

<template>
  <GFrame inner-class="space-y-4 p-5">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h2 class="text-lg font-semibold">{{ title ?? "Shortlist" }}</h2>
      <UCheckbox
        v-if="report.hiddenCount"
        v-model="showNoise"
        :label="`Show brand and off-topic terms (${report.hiddenCount} hidden)`"
      />
      <USelect
        v-if="report.rows.length"
        v-model="sort"
        :items="sorts"
        aria-label="Sort keyword gaps"
      />
    </div>
    <SeoTable
      v-if="asRows(data.warnings).length"
      title="Warnings"
      :rows="asRows(data.warnings)"
    />
    <GEmptyState
      v-if="!report.rows.length"
      :title="
        report.hiddenCount
          ? 'All keyword gaps are hidden by the shortlist filter'
          : 'No keyword gaps matched this run'
      "
      description=""
    />
    <div v-else class="overflow-x-auto">
      <table class="w-full text-left text-sm">
        <thead class="border-b border-default text-muted">
          <tr>
            <th scope="col" class="p-2">Keyword</th>
            <th
              scope="col"
              class="p-2"
              :aria-sort="sort === 'volume' ? 'descending' : undefined"
            >
              Search volume
            </th>
            <th
              scope="col"
              class="p-2"
              :aria-sort="sort === 'kd' ? 'ascending' : undefined"
            >
              <abbr title="Keyword difficulty">KD</abbr>
            </th>
            <th scope="col" class="p-2">Intent</th>
            <th scope="col" class="p-2">Gap</th>
            <th scope="col" class="p-2">Your position</th>
            <th
              v-for="domain in report.domains"
              :key="domain"
              scope="col"
              class="p-2"
            >
              {{ domain }}
            </th>
            <th scope="col" class="p-2">
              Barrier <span class="font-normal">(referring domains)</span>
            </th>
            <th
              v-if="articleLink && projectId !== undefined"
              scope="col"
              class="p-2"
            >
              Article
            </th>
          </tr>
        </thead>
        <tbody class="divide-y divide-default">
          <tr v-for="row in rows" :key="row.keyword">
            <th scope="row" class="p-2 font-medium">{{ row.keyword }}</th>
            <td class="p-2 tabular-nums">{{ displayValue(row.volume) }}</td>
            <td class="p-2 tabular-nums">{{ displayValue(row.kd) }}</td>
            <td class="p-2 capitalize">{{ displayValue(row.intent) }}</td>
            <td class="p-2 capitalize">{{ displayValue(row.gap) }}</td>
            <td class="whitespace-nowrap p-2 tabular-nums">
              <a
                v-if="row.yourUrl && row.yourPosition !== null"
                :href="row.yourUrl"
                class="text-primary underline underline-offset-2"
              >{{ row.yourPosition }}</a>
              <span v-else>{{ row.yourPosition ?? "Not ranking" }}</span>
            </td>
            <td
              v-for="domain in report.domains"
              :key="domain"
              class="p-2 tabular-nums"
            >
              <a
                v-if="
                  row.rankings[domain]?.url &&
                  row.rankings[domain]?.position != null
                "
                :href="row.rankings[domain]?.url ?? undefined"
                class="text-primary underline underline-offset-2"
                >{{ displayValue(row.rankings[domain]?.position) }}</a
              >
              <span v-else>{{
                displayValue(row.rankings[domain]?.position)
              }}</span>
            </td>
            <td class="whitespace-nowrap p-2 tabular-nums">
              <span v-if="row.barrier.minimum !== null">{{ displayValue(row.barrier.minimum) }} min</span>
              <span v-if="row.barrier.median !== null">
                {{ row.barrier.minimum !== null ? " · " : "" }}{{ displayValue(row.barrier.median) }} median
              </span>
              <span v-if="row.barrier.minimum === null && row.barrier.median === null">—</span>
            </td>
            <td
              v-if="articleLink && projectId !== undefined"
              class="p-2 text-right"
            >
              <SeoArticleLink
                v-if="row.article"
                :to="row.article"
                :keyword="row.keyword"
              />
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </GFrame>
</template>
