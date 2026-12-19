<script setup lang="ts">
import { computed, ref } from "vue";
import { useQuery, useQueryState } from "#imports";
import { z } from "zod";
import { formatCreditEstimate } from "../../ai-cost";
import { gapInput } from "../../inputs";
import { competitorDomains } from "../../market";
import { projectSchema, type Project } from "../../projects";
import {
  firstResearchEstimate,
  siteOverviewEstimate,
} from "../../setup-shared";
import {
  asRow,
  asRows,
  jsonObject,
  ga4Total,
  numericValue,
  type SeoRow,
} from "../utils/seo-data";
import { useArticleLink } from "../composables/useArticleLink";
import { useSeoRun } from "../composables/useSeoRun";

const props = defineProps<{
  projectId: string;
  project?: Project;
  combined: boolean;
}>();
const selected = ref<{
  preset: "7d" | "30d" | "90d" | "12m" | "custom";
  start?: string;
  end?: string;
}>({ preset: "30d" });
const brand = ref<"non-brand" | "branded">("non-brand");
const brandViews = [
  { label: "Non-brand queries", value: "non-brand" },
  { label: "Branded queries", value: "branded" },
];
const scope = () => ({
  projectId: props.projectId,
  summaryOnly: !props.combined,
  days: Number.parseInt(selected.value.preset),
  limit: 12,
  brand: brand.value,
});
const report = useQuery("seo-research/queries/report", scope, jsonObject, {
  awaitInitial: false,
});
const reportState = useQueryState(report);
const reportData = computed(() =>
  reportState.value.state === "success" ? reportState.value.data : undefined,
);
const project = computed(
  () =>
    props.project ?? projectSchema.safeParse(reportData.value?.project).data,
);
const competitors = computed(() =>
  project.value
    ? competitorDomains(project.value.domain, project.value.competitors)
    : [],
);
const competitorCount = computed(() => competitors.value.length);
const researchCompetitors = ref<string[]>();
const barrierTop = ref(5);
const chosenCompetitors = computed(
  () => researchCompetitors.value ?? competitors.value,
);
const minVolume = gapInput.shape.minVolume.parse(undefined);
const keywordCounts = useQuery(
  "seo-research/queries/keyword-gap-counts",
  () => ({ projectId: props.projectId, minVolume }),
  z.record(z.string(), z.number().int().nonnegative()),
  { awaitInitial: false, ssr: false },
);
const gsc = computed(() => asRow(reportData.value?.gsc));
const totals = computed(() => asRow(asRow(gsc.value.totals).current));
const previous = computed(() => asRow(asRow(gsc.value.totals).previous));
const coverage = computed(() => asRow(asRow(gsc.value.totals).coverage));
const queryCoverage = computed(() => asRow(gsc.value.declineCoverage));
function observedDates(value: SeoRow) {
  if (
    typeof value.current !== "number" ||
    typeof value.previous !== "number" ||
    typeof value.days !== "number"
  )
    return "Date coverage is unavailable.";
  return `Rows cover ${value.current}/${value.days} current days and ${value.previous}/${value.days} previous days.`;
}
const gapRunId = computed(() => {
  const { runId } = asRow(reportData.value?.gap);
  return typeof runId === "string" ? runId : undefined;
});
const gscPeriod = computed(() => {
  const { days, through } = gsc.value;
  return typeof days === "number" && typeof through === "string"
    ? { days, through }
    : undefined;
});
const trend = computed(() => asRows(gsc.value.trend));
const ranks = computed(() => asRow(reportData.value?.ranks));
const ga4 = computed(() => asRow(reportData.value?.ga4));
const estimates = computed(() =>
  asRow(asRow(reportData.value?.siteOverview).result),
);
const overviewCost = computed(() =>
  formatCreditEstimate(
    siteOverviewEstimate(
      typeof estimates.value.rankedKeywordCount === "number"
        ? estimates.value.rankedKeywordCount
        : undefined,
    ),
  ),
);
const researchCost = (counts: Record<string, number>) =>
  formatCreditEstimate(
    firstResearchEstimate(
      chosenCompetitors.value,
      barrierTop.value,
      typeof estimates.value.rankedKeywordCount === "number"
        ? estimates.value.rankedKeywordCount
        : undefined,
      counts,
    ),
  );
const measured = (value: SeoRow[string] | undefined) =>
  typeof value === "number" ? value : null;
const articleLink = useArticleLink();
const queryArticle =
  articleLink &&
  ((row: SeoRow) =>
    typeof row.query === "string"
      ? articleLink({
          projectId: props.projectId,
          keyword: row.query,
          evidence: {
            position: measured(row.position),
            impressions: measured(row.impressions),
            clicks: measured(row.clicks),
          },
          period: gscPeriod.value,
        })
      : undefined);
const { run, state } = useSeoRun();
function runFirstResearch() {
  return run(
    "first-research",
    {
      confirmed: true,
      projectId: props.projectId,
      competitors: chosenCompetitors.value,
      barrierTop: barrierTop.value,
    },
    ["report", "reports", "keyword-gap-counts"],
  );
}
const sections = [
  { key: "audit", label: "Latest audit" },
  { key: "gap", label: "Keyword gap" },
  { key: "backlinks", label: "Backlinks" },
  { key: "linkGap", label: "Link gap" },
  { key: "localGrid", label: "Local grid" },
];
function delta(key: string) {
  if (coverage.value.complete !== true) return undefined;
  const value = numericValue(previous.value[key]);
  return value ? (numericValue(totals.value[key]) - value) / value : undefined;
}
function breakdown(rows: SeoRow[], key: string) {
  return rows.map((row) => ({
    label: String(row[key]),
    value: numericValue(row.clicks),
  }));
}
</script>

<template>
  <div class="space-y-6">
    <div class="flex flex-wrap justify-between gap-3">
      <PeriodPicker
        v-model="selected"
        :presets="['7d', '30d', '90d']"
        :allow-custom="false"
      />
      <USelect
        v-if="gsc.connected || brand === 'branded'"
        v-model="brand"
        :items="brandViews"
        aria-label="Search Console query type"
      />
      <UButton
        v-if="
          !combined &&
          reportData &&
          (reportData.siteOverview || !competitorCount)
        "
        variant="outline"
        :disabled="state.busy"
        @click="
          run('site-overview', { projectId }, ['report', 'keyword-gap-counts'])
        "
      >
        Refresh site estimates · {{ overviewCost }}
      </UButton>
    </div>
    <Query :query="report">
      <template #loading>
        <div class="grid gap-4 sm:grid-cols-3">
          <SkeletonStat delta />
          <SkeletonStat delta />
          <SkeletonStat />
        </div>
        <GFrame inner-class="space-y-3 p-5"><SkeletonChart /></GFrame>
        <SkeletonTable :columns="4" />
      </template>
      <template #default="{ data }">
        <aside
          v-if="gsc.connected && coverage.complete !== true"
          class="rounded-lg border border-default bg-elevated p-4 text-sm"
          role="status"
        >
          <h2 class="font-semibold">Partial Search Console comparison</h2>
          <p class="mt-1">
            {{ observedDates(coverage) }} Period ends {{ gsc.through }}.
          </p>
          <p>
            Totals use observed days only. Changes are hidden because a missing
            day could mean no activity or a sync gap.
          </p>
        </aside>
        <div class="grid gap-4 sm:grid-cols-3">
          <KpiTile
            label="Search clicks"
            :value="
              gsc.connected && coverage.current !== 0
                ? numericValue(totals.clicks)
                : null
            "
            :delta="delta('clicks')"
          />
          <KpiTile
            label="Impressions"
            :value="
              gsc.connected && coverage.current !== 0
                ? numericValue(totals.impressions)
                : null
            "
            :delta="delta('impressions')"
          />
          <KpiTile
            label="Tracked keywords"
            :value="numericValue(ranks.tracked)"
          />
        </div>
        <template v-if="gsc.connected">
          <GFrame inner-class="space-y-3 p-5">
            <h2 class="text-lg font-semibold">Search Console trend</h2>
            <TrendChart
              v-if="trend.length"
              label="Search Console trend"
              :labels="trend.map(({ day }) => String(day))"
              :series="[
                {
                  name: 'Clicks',
                  values: trend.map((row) => numericValue(row.clicks)),
                  type: 'area',
                },
                {
                  name: 'Impressions',
                  values: trend.map((row) => numericValue(row.impressions)),
                  axis: 1,
                },
              ]"
            />
            <GEmptyState
              v-else
              title="No Search Console activity for this period"
              description=""
            />
          </GFrame>
          <div class="grid min-w-0 gap-5 xl:grid-cols-2">
            <GFrame>
              <h2 class="px-5 pt-5 text-lg font-semibold">Top queries</h2>
              <BreakdownTable
                v-if="asRows(gsc.queries).length"
                :rows="breakdown(asRows(gsc.queries), 'query')"
                label="Query"
                value-label="Clicks"
                format="number"
              />
              <GEmptyState
                v-else
                title="No Search Console queries for this period"
                description=""
              />
            </GFrame>
            <GFrame>
              <h2 class="px-5 pt-5 text-lg font-semibold">Top pages</h2>
              <BreakdownTable
                v-if="asRows(gsc.pages).length"
                :rows="breakdown(asRows(gsc.pages), 'page')"
                label="Page"
                value-label="Clicks"
                format="number"
              />
              <GEmptyState
                v-else
                title="No Search Console pages for this period"
                description=""
              />
            </GFrame>
          </div>
          <SeoTable
            title="Striking distance"
            :rows="asRows(gsc.striking)"
            :fields="['query', 'position', 'impressions', 'clicks']"
            :article="queryArticle"
          />
          <template v-if="combined">
            <SeoTable
              v-if="
                coverage.complete === true && queryCoverage.complete === true
              "
              title="Declining queries"
              :rows="asRows(gsc.declines)"
              :article="queryArticle"
            />
            <p v-else class="rounded-lg border border-default p-4 text-sm">
              Query declines are hidden until both periods have site and query
              data.
              <span v-if="queryCoverage.complete !== true"
                >Query history · {{ observedDates(queryCoverage) }}</span
              >
            </p>
            <SeoTable title="Competing pages" :rows="asRows(gsc.competing)" />
            <SeoTable
              v-if="ga4.connected"
              title="Search landing pages and GA4 engagement"
              :rows="asRows(gsc.pages)"
            />
          </template>
        </template>
        <GEmptyState
          v-else
          title="Search Console isn’t connected"
          description="In Graphed Warehouse, select this project’s account and connect its Search Console property."
        >
          <UButton
            to="https://graphed.com/warehouse/create/google-search-console"
            target="_blank"
            variant="outline"
          >
            Connect Search Console
          </UButton>
        </GEmptyState>
        <GEmptyState
          v-if="!data.siteOverview || (competitorCount && !data.gap)"
          :title="
            data.siteOverview
              ? 'Keyword gap research hasn’t run yet'
              : 'Site research hasn’t run yet'
          "
          :description="
            competitorCount
              ? 'Get site estimates and find keyword gaps.'
              : 'Add a competitor in Project settings to run site and keyword gap research.'
          "
        >
          <div v-if="competitorCount" class="space-y-4 text-left">
            <SeoFirstResearchScope
              v-model:selected="researchCompetitors"
              v-model:barrier-top="barrierTop"
              :competitors="competitors"
            />
            <Query :query="keywordCounts" loading="spinner">
              <template #default="{ data: counts }">
                <p class="text-sm text-muted">
                  Estimated cost {{ researchCost(counts) }}
                </p>
              </template>
            </Query>
            <UButton :disabled="state.busy" @click="runFirstResearch">
              Run research
            </UButton>
          </div>
          <UButton v-else to="/seo/projects">Manage projects</UButton>
        </GEmptyState>
        <template v-if="combined">
          <div class="grid gap-4 sm:grid-cols-3">
            <KpiTile label="Top 3 rankings" :value="numericValue(ranks.top3)" />
            <KpiTile
              label="Top 10 rankings"
              :value="numericValue(ranks.top10)"
            />
            <KpiTile
              label="GA4 organic sessions"
              :value="ga4.connected ? ga4Total(ga4, 'organicSessions') : null"
            />
          </div>
          <SeoTable title="Rank movers" :rows="asRows(ranks.movers)" />
          <template v-for="item in sections" :key="item.key">
            <SeoAuditResult
              v-if="item.key === 'audit' && data.audit"
              :data="asRow(asRow(data.audit).result)"
            />
            <SeoKeywordGapResult
              v-else-if="item.key === 'gap' && data.gap"
              title="Keyword gap shortlist"
              :data="asRow(asRow(data.gap).result)"
              :topics="project?.about"
              :project-id="projectId"
              :run-id="gapRunId"
            />
            <GFrame v-else-if="data[item.key]" inner-class="space-y-4 p-5">
              <h2 class="text-lg font-semibold">{{ item.label }}</h2>
              <SeoResult :data="asRow(asRow(data[item.key]).result)" />
            </GFrame>
          </template>
        </template>
        <GFrame
          v-if="Object.keys(estimates).length"
          inner-class="space-y-4 p-5"
        >
          <h2 class="text-lg font-semibold">Site estimates</h2>
          <SeoResult
            :data="estimates"
            :empty-messages="{
              topPages: 'No ranking pages found yet.',
              topKeywords: 'No ranking keywords found yet.',
            }"
          />
        </GFrame>
      </template>
    </Query>
  </div>
</template>
