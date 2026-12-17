<script setup lang="ts">
import { computed, ref } from "vue";
import { useQueryState } from "#imports";
import { retagEstimate } from "../../budget";
import { platform } from "../../inputs";
import type { useAsQuery, AsResult } from "../composables/useAsQuery";
import { useAsRun } from "../composables/useAsRun";
import { credits, estimateText, platformNames } from "../utils/as-display";

const runs = useAsRun();
const { report, estimate } = defineProps<{
  competitorCount: number;
  report: ReturnType<typeof useAsQuery<"competitors">>;
  estimate: ReturnType<typeof useAsQuery<"estimate">>;
}>();
const estimateState = useQueryState(estimate);
const action = ref<"pull" | "retag">();

const pullQuote = computed(() => {
  const state = estimateState.value;
  return state.state === "success" && !state.refreshing
    ? state.data
    : undefined;
});
function platformStats(
  company: AsResult<"competitors">["competitors"][number],
) {
  return platform.options.flatMap((item) => {
    const stats = company.platforms[item];
    return stats ? [{ item, ...stats }] : [];
  });
}

function confirm() {
  if (!action.value || runs.state.busy) return;
  const selected = action.value;
  if (selected === "pull" && !pullQuote.value) return;
  action.value = undefined;
  void runs.run(selected, { confirmed: true }, [
    "ads",
    "ad",
    "competitors",
    "estimate",
  ]);
}
</script>

<template>
  <div class="space-y-4">
    <div class="flex flex-wrap items-center gap-2">
      <Query :query="estimate">
        <template #loading>
          <Skeleton label="Loading pull estimate" class="h-8 w-20" />
        </template>
        <template #error="{ retry }">
          <AsQueryError
            title="Couldn’t load the pull estimate"
            @retry="retry()"
          />
        </template>
        <template #default="{ refreshing }">
          <UButton
            :disabled="runs.state.busy || refreshing"
            @click="action = 'pull'"
          >
            Pull now
          </UButton>
        </template>
      </Query>
      <UButton
        variant="outline"
        :disabled="runs.state.busy"
        @click="action = 'retag'"
      >
        Re-tag
      </UButton>
    </div>
    <Query :query="report" :is-empty="(data) => data.competitors.length === 0">
      <template #loading>
        <div class="grid gap-4 xl:grid-cols-3">
          <GFrame
            v-for="company in competitorCount || 1"
            :key="company"
            inner-class="h-full space-y-5 p-4 sm:p-5"
          >
            <div
              role="status"
              aria-busy="true"
              aria-label="Loading competitor"
              class="space-y-5"
            >
              <SkeletonText decorative :lines="2" />
              <div
                class="grid grid-cols-3 divide-x divide-ink/10 border-y border-ink/10 py-3"
              >
                <div
                  v-for="item in platform.options"
                  :key="item"
                  class="grid justify-items-center gap-1"
                >
                  <Skeleton decorative class="h-3 w-10" />
                  <Skeleton decorative class="h-7 w-8" />
                  <Skeleton decorative class="h-3 w-10" />
                </div>
              </div>
              <SkeletonText decorative :lines="3" />
              <SkeletonText decorative :lines="3" />
              <Skeleton decorative class="h-8 w-24" />
            </div>
          </GFrame>
        </div>
      </template>
      <template #error="{ retry }">
        <AsQueryError title="Couldn’t load competitors" @retry="retry()" />
      </template>
      <template #empty>
        <GEmptyState
          title="No competitors configured"
          description="Add competitors in Settings to start tracking their ads."
        >
          <UButton to="/ads/settings">Open Settings</UButton>
        </GEmptyState>
      </template>
      <template #default="{ data }">
        <div class="grid gap-4 xl:grid-cols-3">
          <GFrame
            v-for="company in data.competitors"
            :key="company.domain"
            inner-class="h-full space-y-5 p-4 sm:p-5"
          >
            <div class="flex flex-wrap items-start justify-between gap-2">
              <div class="min-w-0">
                <h2 class="text-lg font-semibold">{{ company.name }}</h2>
                <p class="break-all text-sm text-muted">{{ company.domain }}</p>
              </div>
              <GPill tone="success">
                {{ company.newThisWeek }} new this week
              </GPill>
            </div>
            <dl
              class="grid grid-cols-3 divide-x divide-ink/10 border-y border-ink/10 py-3 text-center"
            >
              <div
                v-for="{ item, ads, active } in platformStats(company)"
                :key="item"
              >
                <dt class="text-xs text-muted">{{ platformNames[item] }}</dt>
                <dd class="text-xl font-semibold tabular-nums">
                  {{ ads }}
                </dd>
                <dd class="text-xs text-muted">{{ active }} active</dd>
              </div>
            </dl>
            <div class="space-y-2">
              <h3 class="text-sm font-semibold">Top hooks</h3>
              <AsRankedTags :items="company.topHooks" />
            </div>
            <div class="space-y-2">
              <h3 class="text-sm font-semibold">Top angles</h3>
              <AsRankedTags :items="company.topAngles" />
            </div>
            <UButton
              :to="{ path: '/ads', query: { competitor: company.domain } }"
              variant="outline"
            >
              Browse ads
            </UButton>
          </GFrame>
        </div>
      </template>
    </Query>
    <AsConfirm
      v-if="action === 'retag'"
      title="Re-tag library ads"
      :cost="estimateText(retagEstimate)"
      :busy="runs.state.busy"
      description="Tag up to 300 ads that are still missing tags."
      @close="action = undefined"
      @confirm="confirm"
    />
    <AsConfirm
      v-if="action === 'pull'"
      title="Pull competitor ads"
      :cost="pullQuote ? estimateText(pullQuote.pull) : ''"
      :ceiling="
        pullQuote
          ? `${credits(pullQuote.remainingToday)} credits remaining today.`
          : undefined
      "
      :busy="runs.state.busy"
      description="Read recent competitor ads and tag new creative."
      @close="action = undefined"
      @confirm="confirm"
    >
      <template #estimate>
        <AsQueryError
          v-if="estimateState.state === 'error'"
          title="Couldn’t load the pull estimate"
          @retry="estimateState.retry()"
        />
        <p v-else-if="pullQuote" class="font-semibold">
          {{ estimateText(pullQuote.pull) }}
        </p>
        <Skeleton
          v-else
          label="Loading pull estimate"
          class="h-6 w-64 max-w-full"
        />
      </template>
    </AsConfirm>
  </div>
</template>
