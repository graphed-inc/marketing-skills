<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import { useQueryState } from "#imports";
import { z } from "zod";
import { formatCreditEstimate } from "../../ai-cost";
import {
  backlinksEstimate,
  keywordResearchEstimate,
  linkGapEstimate,
  localGridEstimate,
  serpCheckEstimate,
  siteAuditEstimate,
} from "../../setup-shared";
import { auditInput } from "../../audit";
import { rankKeywordIdeas } from "../../keywords";
import {
  backlinkRowCap,
  gapInput,
  keywordInput,
  serpInput,
} from "../../inputs";
import { localGridInput } from "../../local-grid";
import { useSeoRun } from "../composables/useSeoRun";
import {
  useSeoKeywordGapCounts,
  useSeoReports,
  type SeoReportsQuery,
  type SeoResearchKind,
} from "../composables/useSeoReports";
import {
  asRow,
  asRows,
  numericValue,
  reportDateLabel,
  type SeoJson,
  type SeoRow,
} from "../utils/seo-data";

const props = defineProps<{
  projectId: string;
  kind: SeoResearchKind;
  title: string;
  competitors?: string[];
  domain?: string;
  topics?: string;
  reports?: SeoReportsQuery;
}>();
const { run, state } = useSeoRun();
const defaultRowCap = backlinkRowCap.parse(undefined);
const form = reactive({
  seed: "",
  keyword: "",
  business: "",
  minVolume: 50,
  maxRows: defaultRowCap,
  barrierTop: 0,
  maxPages: 30,
  lighthouse: true,
  size: 5,
  spacingKm: 1.5,
});
const schemas: Record<
  SeoResearchKind,
  z.ZodType<Record<string, string | number | boolean>>
> = {
  "keyword-research": keywordInput.pick({ seed: true }).strip(),
  "keyword-gap": z.object({
    minVolume: gapInput.shape.minVolume,
    barrierTop: gapInput.shape.barrierTop,
  }),
  backlinks: z.object({ maxRows: backlinkRowCap }),
  "link-gap": z.object({ maxRows: backlinkRowCap }),
  "serp-check": serpInput.pick({ keyword: true }).strip(),
  "site-audit": auditInput.pick({ maxPages: true, lighthouse: true }).strip(),
  "local-grid": localGridInput
    .pick({ business: true, keyword: true, size: true, spacingKm: true })
    .strip(),
};
const actionLabel: Record<SeoResearchKind, string> = {
  "keyword-research": "Research keywords",
  "keyword-gap": "Find keyword gaps",
  backlinks: "Check backlinks",
  "link-gap": "Find link gaps",
  "serp-check": "Check SERP",
  "site-audit": "Run audit",
  "local-grid": "Check local rankings",
};
const scope = { projectId: props.projectId };
const reports =
  props.reports ?? useSeoReports(props.kind, () => props.projectId);
const selected = ref<string[]>();
const chosenCompetitors = computed(
  () => selected.value ?? props.competitors ?? [],
);
const backlinkKind =
  props.kind === "backlinks" || props.kind === "link-gap" ? props.kind : null;
const rowCap = computed(() => backlinkRowCap.safeParse(form.maxRows).data);
const backlinkCost = computed(() => {
  if (!backlinkKind || !props.competitors || rowCap.value === undefined)
    return "";
  const estimate =
    backlinkKind === "link-gap" ? linkGapEstimate : backlinksEstimate;
  return formatCreditEstimate(
    estimate(chosenCompetitors.value.length, rowCap.value),
    true,
  );
});
const researchCost = computed(() => {
  switch (props.kind) {
    case "keyword-research":
      return formatCreditEstimate(
        keywordResearchEstimate(keywordInput.shape.limit.parse(undefined)),
      );
    case "serp-check":
      return formatCreditEstimate(serpCheckEstimate);
    case "local-grid":
      return formatCreditEstimate(localGridEstimate(form.size));
    case "site-audit": {
      const maxPages = auditInput.shape.maxPages.safeParse(form.maxPages);
      return maxPages.success
        ? formatCreditEstimate(
            siteAuditEstimate(maxPages.data, form.lighthouse),
          )
        : "";
    }
    default:
      return "";
  }
});
const reportState = useQueryState(reports);
const gapCounts =
  props.kind === "keyword-gap"
    ? useSeoKeywordGapCounts(() =>
        chosenCompetitors.value.length &&
        reportState.value.state !== "loading" &&
        reportState.value.state !== "starting"
          ? {
              projectId: props.projectId,
              minVolume:
                gapInput.shape.minVolume.safeParse(form.minVolume).data ?? 50,
            }
          : undefined,
      )
    : undefined;
const history = computed(() =>
  reportState.value.state === "success" ? reportState.value.data : [],
);
const selectedRun = ref("");
watch(history, () => {
  selectedRun.value = "";
});
const active = computed({
  get: () =>
    history.value.some(({ runId }) => runId === selectedRun.value)
      ? selectedRun.value
      : (history.value[0]?.runId ?? ""),
  set: (runId: string) => {
    selectedRun.value = runId;
  },
});
const result = computed(() =>
  asRow(history.value.find((row) => row.runId === active.value)?.result),
);
const showUnrelated = ref(false);
watch(active, () => {
  showUnrelated.value = false;
});
const ideas = computed(() => {
  const { keywords, seed } = result.value;
  if (typeof seed !== "string") return [];
  return rankKeywordIdeas(
    asRows(keywords).flatMap((row) =>
      typeof row.keyword === "string"
        ? [
            {
              ...row,
              keyword: row.keyword,
              volume: typeof row.volume === "number" ? row.volume : null,
            },
          ]
        : [],
    ),
    seed,
    props.topics,
  );
});
const unrelatedCount = computed(
  () => ideas.value.filter(({ relevant }) => !relevant).length,
);
const keywordResult = computed(() => ({
  ...result.value,
  keywords: ideas.value.flatMap(({ row, relevant }) =>
    relevant || showUnrelated.value ? [row] : [],
  ),
}));
const grid = computed(() => {
  const cells = asRows(result.value.grid);
  const size = numericValue(result.value.size);
  return Array.from({ length: size }, (_, row) => ({
    row: row + 1,
    ...Object.fromEntries(
      cells
        .filter((cell) => cell.row === row)
        .map((cell) => [
          `Column ${numericValue(cell.col) + 1}`,
          cell.rank ?? "Unranked",
        ]),
    ),
  }));
});

async function submit(input: SeoJson) {
  const payload: SeoRow = { ...scope, ...asRow(input) };
  if (backlinkKind && !backlinkCost.value) return;
  if (backlinkKind || props.kind === "keyword-gap")
    payload.competitors = chosenCompetitors.value;
  await run(props.kind, payload, [
    "reports",
    "report",
    "audit-history",
    "latest-audit",
    "keyword-gap-counts",
  ]);
}
</script>

<template>
  <div class="space-y-4">
    <GFrame inner-class="space-y-4 p-5">
      <h2 class="text-lg font-semibold">{{ title }}</h2>
      <GForm :schema="schemas[kind]" :state="form" @submit="submit">
        <UFormField
          v-if="kind === 'keyword-research'"
          label="Seed keyword"
          name="seed"
        >
          <UInput
            v-model="form.seed"
            class="w-full"
            placeholder="conversion analysis"
          />
        </UFormField>
        <UFormField
          v-if="kind === 'local-grid'"
          label="Business name and city"
          name="business"
        >
          <UInput
            v-model="form.business"
            class="w-full"
            placeholder="Doppio Coffee, San Francisco"
          />
        </UFormField>
        <UFormField
          v-if="kind === 'serp-check' || kind === 'local-grid'"
          label="Keyword"
          name="keyword"
        >
          <UInput v-model="form.keyword" class="w-full" />
        </UFormField>
        <template v-if="kind === 'keyword-gap'">
          <SeoFirstResearchScope
            v-if="competitors?.length"
            v-model:selected="selected"
            v-model:barrier-top="form.barrierTop"
            :competitors="competitors"
          />
          <p v-else class="text-sm text-muted">
            Add a competitor in Project settings to run a keyword gap analysis.
          </p>
          <UFormField label="Minimum search volume" name="minVolume">
            <UInput v-model.number="form.minVolume" type="number" :min="0" />
          </UFormField>
          <template v-if="chosenCompetitors.length">
            <Spinner
              v-if="reportState.state === 'loading' || reportState.state === 'starting'"
              label="Loading keyword gap estimate"
            />
            <SeoKeywordGapEstimate
              v-else-if="gapCounts"
              :counts="gapCounts"
              :barrier-top="form.barrierTop"
              :domain="domain"
              :competitors="chosenCompetitors"
            />
          </template>
        </template>
        <template v-if="backlinkKind">
          <UFormField
            :label="
              kind === 'link-gap'
                ? 'Maximum rows per target set'
                : 'Maximum rows per backlink table'
            "
            name="maxRows"
          >
            <UInput
              v-model.number="form.maxRows"
              type="number"
              :min="1"
              :max="1000"
            />
          </UFormField>
          <p
            v-if="kind === 'link-gap' && !competitors?.length"
            class="text-sm text-muted"
          >
            Add a competitor in Project settings to run a link gap analysis.
          </p>
          <p
            v-else-if="backlinkCost"
            class="text-sm text-muted"
            aria-live="polite"
          >
            Estimated cost {{ backlinkCost }} before cache savings.
          </p>
        </template>
        <template v-if="kind === 'site-audit'">
          <UFormField label="Maximum crawl pages" name="maxPages">
            <UInput
              v-model.number="form.maxPages"
              type="number"
              :min="0"
              :max="300"
            />
          </UFormField>
          <UCheckbox v-model="form.lighthouse" label="Run mobile Lighthouse" />
        </template>
        <template v-if="kind === 'local-grid'">
          <UFormField label="Grid size" name="size">
            <USelect
              v-model="form.size"
              :items="[
                { label: '3 × 3', value: 3 },
                { label: '5 × 5', value: 5 },
                { label: '7 × 7', value: 7 },
              ]"
            />
          </UFormField>
          <UFormField label="Spacing (km)" name="spacingKm">
            <UInput
              v-model.number="form.spacingKm"
              type="number"
              :min="0.3"
              :max="20"
              :step="0.1"
            />
          </UFormField>
        </template>
        <p v-if="researchCost" class="text-sm text-muted">
          Estimated cost {{ researchCost }} before cache savings.
        </p>
        <UButton
          type="submit"
          :disabled="
            state.busy ||
            ((kind === 'keyword-gap' || kind === 'link-gap') &&
              !chosenCompetitors.length) ||
            (Boolean(backlinkKind) && !backlinkCost)
          "
        >
          {{ actionLabel[kind] }}
        </UButton>
      </GForm>
    </GFrame>
    <Query :query="reports">
      <template #loading>
        <Skeleton decorative class="h-8 w-44" />
        <div v-if="kind === 'local-grid'" class="grid gap-4 sm:grid-cols-3">
          <SkeletonStat v-for="metric in 3" :key="metric" />
        </div>
        <SkeletonTable :columns="3" />
      </template>
      <template #default="{ data }">
        <USelect
          v-model="active"
          :items="
            data.map(({ runId, completedAt }) => ({
              value: runId,
              label: reportDateLabel(completedAt),
            }))
          "
          :aria-label="`${title} run`"
        />
        <template v-if="kind === 'local-grid'">
          <div class="grid gap-4 sm:grid-cols-3">
            <KpiTile
              label="Ranked locations"
              :value="numericValue(result.found)"
            />
            <KpiTile
              label="Top 3 locations"
              :value="numericValue(result.top3)"
            />
            <KpiTile
              label="Average rank"
              :value="
                typeof result.avgRank === 'number' ? result.avgRank : null
              "
            />
          </div>
          <SeoTable title="Rank by grid point (north to south)" :rows="grid" />
        </template>
        <SeoAuditResult v-if="kind === 'site-audit'" :data="result" />
        <SeoKeywordGapResult
          v-else-if="kind === 'keyword-gap'"
          :data="result"
          :topics="topics"
          :project-id="projectId"
          :run-id="active"
        />
        <template v-else-if="kind === 'keyword-research'">
          <UCheckbox
            v-if="unrelatedCount"
            v-model="showUnrelated"
            :label="`Show unrelated ideas (${unrelatedCount})`"
          />
          <SeoResult :data="keywordResult" />
        </template>
        <SeoResult
          v-else
          :data="result"
          :primary="
            kind === 'local-grid'
              ? ['business', 'competitors', 'grid', 'warnings']
              : undefined
          "
        />
      </template>
      <template #empty>
        <GEmptyState
          title="This analysis hasn’t run yet"
          description="Run this analysis to see results for the selected project."
        />
      </template>
    </Query>
  </div>
</template>
