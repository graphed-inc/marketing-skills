<script setup lang="ts">
import { useAsQuery } from "../composables/useAsQuery";
import { percent } from "../utils/as-display";

defineProps<{ competitorCount: number }>();
const summary = useAsQuery("setup-summary");
</script>

<template>
  <div class="space-y-5">
    <Query :query="summary" :is-empty="(data) => data.summary === null">
      <template #loading>
        <Skeleton label="Loading setup summary" class="h-7 w-36" />
        <section class="space-y-2">
          <Skeleton decorative class="h-6 w-36" />
          <ul class="grid gap-2 sm:grid-cols-3">
            <li
              v-for="tile in competitorCount"
              :key="tile"
              class="rounded-lg border border-ink/10 p-3"
            >
              <Skeleton decorative class="h-5 w-28" />
              <Skeleton decorative class="h-7 w-16" />
              <Skeleton decorative class="mt-0.5 h-5 w-20" />
            </li>
          </ul>
        </section>
        <SkeletonText :lines="4" />
        <SkeletonText :lines="4" />
      </template>
      <template #error="{ retry }">
        <AsQueryError
          title="Couldn’t load the setup summary"
          @retry="retry()"
        />
      </template>
      <template #empty>
        <GEmptyState
          title="Setup summary unavailable"
          description="Open the Library or Gaps to see your results."
        />
      </template>
      <template #default="{ data }">
        <h2 class="text-xl font-semibold">Setup complete</h2>
        <template v-if="data.summary">
          <section class="space-y-2">
            <h3 class="font-semibold">Ads per competitor</h3>
            <ul
              v-if="data.summary.competitors.length"
              class="grid gap-2 sm:grid-cols-3"
            >
              <li
                v-for="company in data.summary.competitors"
                :key="company.domain"
                class="rounded-lg border border-ink/10 p-3"
              >
                <p class="text-sm font-medium">{{ company.name }}</p>
                <p class="text-xl font-semibold">
                  {{
                    Object.values(company.platforms).reduce(
                      (sum, row) => sum + row.ads,
                      0,
                    )
                  }}
                  ads
                </p>
                <NuxtLink
                  :to="{ path: '/ads', query: { competitor: company.domain } }"
                  class="text-sm text-ember-ink underline"
                >
                  Browse ads
                </NuxtLink>
              </li>
            </ul>
            <p v-else class="text-sm text-muted">
              Add competitors in
              <NuxtLink to="/ads/settings" class="text-ember-ink underline"
                >
Settings
</NuxtLink
              >
              to track their ads.
            </p>
          </section>
          <section class="space-y-2">
            <h3 class="font-semibold">Top hooks</h3>
            <AsRankedTags :items="data.summary.topHooks" />
          </section>
          <section class="space-y-2">
            <h3 class="font-semibold">Top gaps</h3>
            <ul
              v-if="data.summary.topGaps.length"
              class="divide-y divide-ink/10"
            >
              <li
                v-for="gap in data.summary.topGaps"
                :key="`${gap.persona}:${gap.need}`"
                class="flex items-center justify-between gap-3 py-2 text-sm"
              >
                <NuxtLink
                  :to="{
                    path: '/ads/gaps',
                    query: {
                      runId: gap.runId,
                      persona: gap.persona,
                      need: gap.need,
                    },
                  }"
                  class="text-ember-ink underline"
                >
                  {{ gap.personaName }} · {{ gap.needLabel?.[1] }}
                </NuxtLink>
                <GPill>{{ percent(gap.score) }}</GPill>
              </li>
            </ul>
            <p v-else class="text-sm text-muted">
              No open gaps were recorded. You can run research from Gaps.
            </p>
          </section>
        </template>
      </template>
    </Query>
    <div class="flex flex-wrap gap-2">
      <UButton to="/ads">Open Library</UButton>
      <UButton to="/ads/gaps" variant="outline">Open Gaps</UButton>
    </div>
  </div>
</template>
