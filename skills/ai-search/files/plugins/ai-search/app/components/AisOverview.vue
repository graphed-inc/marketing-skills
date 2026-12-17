<script setup lang="ts">
import { formatEstimate } from "../utils/ais-data";
import { computed, ref } from "vue";
import { useQueryState } from "#imports";
import { availableEngines } from "../../engines-shared";
import { defaultEngines } from "../../inputs";
import { useAisQuery, type AisResult } from "../composables/useAisQuery";
import { useAisRun } from "../composables/useAisRun";

const runs = useAisRun();
const confirm = ref(false);
const report = useAisQuery("overview");
const estimate = useAisQuery("estimate");
const project = useAisQuery("project");
const projectState = useQueryState(project);
const barRows = computed(() => {
  const state = projectState.value;
  return state.state === "success"
    ? {
        engines: availableEngines(state.data.engines).length,
        brands: 1 + state.data.competitors.length,
      }
    : { engines: availableEngines(defaultEngines).length, brands: 3 };
});
type Report = AisResult<"overview">;
const own = (brands: Report["brands"]) =>
  brands.find(({ key }) => key === "me");
const visibility = (brands: Report["brands"]) => {
  const brand = own(brands);
  return brand?.answers ? brand.visibility : null;
};
const shareOfVoice = (brands: Report["brands"]) => {
  const brand = own(brands);
  return brand && brands.some(({ mentions }) => mentions > 0)
    ? brand.sov
    : null;
};
const engineBars = (engines: Report["engines"]) =>
  engines.flatMap(({ name, brands }) => {
    const brand = own(brands);
    return brand?.answers
      ? [{ name, value: brand.visibility, accent: true }]
      : [];
  });
const voiceBars = (brands: Report["brands"]) =>
  brands.some(({ mentions }) => mentions > 0)
    ? brands.map(({ name, sov, key }) => ({
        name,
        value: sov,
        accent: key === "me",
      }))
    : [];
const trendLabels = (trend: Report["trend"]) =>
  trend.map(({ capturedAt }) =>
    capturedAt
      ? new Date(capturedAt).toLocaleDateString("en", {
          month: "short",
          day: "numeric",
          timeZone: "UTC",
        })
      : "Check",
  );
const fraction = (value: number | null) =>
  value === null ? null : value / 100;
const trendSeries = (trend: Report["trend"]) => [
  {
    name: "Visibility (%)",
    values: trend.map(({ brands }) => visibility(brands)),
  },
  {
    name: "Share of voice (%)",
    values: trend.map(({ brands }) => shareOfVoice(brands)),
  },
];
const noAnswers = (data: Report) => data.answers === 0;
const canRun = (data: AisResult<"estimate">) =>
  data.prompts > 0 && data.engines.length > 0;
async function startCheck() {
  confirm.value = false;
  await runs.run("check", {}, [
    "overview",
    "plan",
    "prompts",
    "competitors",
    "answers",
    "citations",
    "facts",
    "estimate",
    "traffic",
  ]);
}
</script>

<template>
  <div class="min-w-0 space-y-6">
    <div class="flex flex-wrap items-center justify-between gap-4">
      <div class="min-w-0">
        <GPageHeader title="Overview" />
        <Query :query="project">
          <template #loading>
            <SkeletonText :lines="1" label="Loading project details" />
          </template>
          <template #default="{ data }">
            <p class="text-sm text-muted">
              {{ data.brand }} · {{ data.domain }}
            </p>
          </template>
        </Query>
      </div>
      <Query :query="estimate">
        <template #loading>
          <Skeleton class="h-9 w-24" label="Loading check estimate" />
        </template>
        <template #default="{ data, refreshing }">
          <UButton
            :disabled="runs.state.busy || !canRun(data) || refreshing"
            @click="confirm = true"
          >
            Run check
          </UButton>
          <UModal
            v-model:open="confirm"
            title="Run a visibility check"
            description="Sample your active prompts across every selected engine."
          >
            <template #body>
              <div class="space-y-3">
                <p class="font-semibold">{{ formatEstimate(data) }}</p>
                <p class="text-sm text-muted">
                  {{ data.prompts }} prompts across
                  {{ data.engines.length }} engines.
                </p>
                <p class="text-sm text-muted">
                  {{ data.remainingToday }} credits remain in today’s budget.
                  The check stops when the budget is reached.
                </p>
              </div>
            </template>
            <template #footer>
              <UButton variant="outline" @click="confirm = false">
                Cancel
              </UButton>
              <UButton
                :disabled="runs.state.busy || !canRun(data) || refreshing"
                @click="startCheck"
              >
                Yes, run
              </UButton>
            </template>
          </UModal>
        </template>
      </Query>
    </div>
    <GFrame v-if="runs.state.busy" inner-class="p-4">
      <RunProgress
        :message="runs.state.message"
        :cancellable="Boolean(runs.handle.value)"
        :cancelling="runs.state.cancelling"
        @cancel="runs.cancel"
      />
    </GFrame>
    <Query :query="report" :is-empty="noAnswers">
      <template #loading>
        <div
          class="space-y-6"
          role="status"
          aria-label="Loading visibility metrics"
          aria-busy="true"
        >
          <div class="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-hidden="true">
            <SkeletonStat v-for="tile in 4" :key="tile" />
          </div>
          <SkeletonText :lines="1" decorative />
          <div class="grid gap-4 xl:grid-cols-2">
            <AisBars
              title="Visibility by engine"
              :skeleton-rows="barRows.engines"
            />
            <AisBars
              title="Share of voice by brand"
              :skeleton-rows="barRows.brands"
            />
          </div>
          <GFrame inner-class="space-y-4 p-4 sm:p-6">
            <h2 class="font-semibold">Trend across checks</h2>
            <SkeletonChart />
          </GFrame>
        </div>
      </template>
      <template #empty>
        <GFrame>
          <GEmptyState
            title="No successful answers yet"
            description="Run a visibility check with active prompts to collect answers."
          >
            <UButton to="/ai-search/prompts" variant="outline">
              Review prompts
            </UButton>
          </GEmptyState>
        </GFrame>
      </template>
      <template #default="{ data }">
        <div class="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <KpiTile
            label="Visibility"
            :value="fraction(visibility(data.brands))"
            format="percent"
          />
          <KpiTile
            label="Share of voice"
            :value="fraction(shareOfVoice(data.brands))"
            format="percent"
          />
          <KpiTile
            label="Avg. position"
            :value="own(data.brands)?.position ?? null"
          />
          <KpiTile label="Wrong facts" :value="data.factFlags" />
        </div>
        <p class="text-sm text-muted">
          Last {{ data.days }} days · {{ data.answers }} successful answers.
          Visibility and share of voice use unbranded prompts.
        </p>
        <div class="grid gap-4 xl:grid-cols-2">
          <AisBars
            title="Visibility by engine"
            :rows="engineBars(data.engines)"
            empty="No successful unbranded answers by engine."
          />
          <AisBars
            title="Share of voice by brand"
            :rows="voiceBars(data.brands)"
            empty="No tracked brands were named in unbranded answers."
          />
        </div>
        <GFrame inner-class="space-y-4 p-4 sm:p-6">
          <h2 class="font-semibold">Trend across checks</h2>
          <TrendChart
            v-if="data.trend.length > 1"
            :labels="trendLabels(data.trend)"
            :series="trendSeries(data.trend)"
            label="Visibility and share of voice across checks"
          />
          <GEmptyState
            v-else
            class="min-h-[300px]"
            title="Trend appears after two checks"
            description="Run another check to compare visibility and share of voice."
          />
        </GFrame>
      </template>
    </Query>
  </div>
</template>
