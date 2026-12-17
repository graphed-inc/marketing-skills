<script setup lang="ts">
import { useAisQuery } from "../composables/useAisQuery";

const plan = useAisQuery("plan");
const reportLabels = {
  prompts: "View prompt answers",
  citations: "View citations",
  facts: "View fact flags",
};
</script>

<template>
  <Query :query="plan">
    <template #loading>
      <GFrame inner-class="divide-y divide-ink/10">
        <div v-for="row in 3" :key="row" class="p-4 sm:p-6">
          <SkeletonText :lines="3" label="Loading action plan" />
        </div>
      </GFrame>
    </template>
    <template #default="{ data }">
      <GFrame>
        <template v-if="data.runId === null">
          <GEmptyState
            title="Run a check to get an action plan"
            description="The plan uses answers saved by your latest finished visibility check."
          >
            <UButton to="/ai-search" variant="outline">Go to Run check</UButton>
          </GEmptyState>
        </template>
        <GEmptyState
          v-else-if="!data.rows.length"
          title="No findings in the latest finished check"
          description="Rival wins, citation opportunities, and wrong facts appear here when the check finds them."
        />
        <ol v-else class="divide-y divide-ink/10">
          <li
            v-for="row in data.rows"
            :key="JSON.stringify(row.target.query)"
            class="flex flex-wrap items-start justify-between gap-4 p-4 sm:p-6"
          >
            <div class="min-w-0 flex-1 basis-64 space-y-2">
              <h2 class="break-words font-semibold">{{ row.title }}</h2>
              <p class="text-sm text-muted">{{ row.why }}</p>
              <NuxtLink
                :to="{
                  path: `/ai-search/${row.target.section}`,
                  query: row.target.query,
                }"
                class="inline-block text-sm text-ember-ink underline underline-offset-2"
              >
                {{ reportLabels[row.target.section] }}
              </NuxtLink>
            </div>
            <GPill>Impact {{ row.impact }}/100</GPill>
          </li>
        </ol>
      </GFrame>
    </template>
  </Query>
</template>
