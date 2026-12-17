<script setup lang="ts">
import { reactive } from "vue";
import { z } from "zod";
import type { SeoRankingsQueries } from "../composables/useSeoRankings";
import { useSeoRun } from "../composables/useSeoRun";
import { formatCreditEstimate } from "../../ai-cost";
import { dailyTrackingEstimate } from "../../setup-shared";
import { trackKeywordsInput } from "../../inputs";

const props = defineProps<{ projectId: string; queries: SeoRankingsQueries }>();
const scope = { projectId: props.projectId };
const { run, state } = useSeoRun();
const { summary: rankings, history, selected } = props.queries;
const rankFields = ["keyword", "position", "change", "status", "url"];
const checkCost = (count: number) =>
  formatCreditEstimate(dailyTrackingEstimate(count));
const form = reactive({ keywords: "" });
const split = (text: string) =>
  text
    .split(/[,\n]/)
    .map((word) => word.trim())
    .filter(Boolean);
const terms = trackKeywordsInput.shape.keywords;
const schema = z.object({
  keywords: z
    .string()
    .refine(
      (text) => terms.safeParse(split(text)).success,
      "Enter between 1 and 500 valid keywords",
    ),
});
const invalidate = ["rankings", "rank-summary", "rank-history", "report"];
async function add(input: z.output<typeof schema>) {
  const keywords = terms.parse(split(input.keywords));
  if (await run("add-tracked-keywords", { ...scope, keywords }, invalidate))
    form.keywords = "";
}
</script>

<template>
  <div class="space-y-5">
    <GFrame inner-class="space-y-4 p-5">
      <GForm :schema="schema" :state="form" @submit="add">
        <UFormField
          label="Keywords to track"
          name="keywords"
          hint="Separate keywords with commas or new lines"
        >
          <UTextarea
            v-model="form.keywords"
            class="w-full"
            placeholder="conversion analysis"
          />
        </UFormField>
        <div class="flex flex-wrap gap-3">
          <UButton type="submit" :disabled="state.busy">Add keywords</UButton>
          <UButton
            variant="outline"
            :disabled="state.busy"
            @click="run('import-tracked-keywords', scope, invalidate)"
          >
            Import from Search Console
          </UButton>
          <Query :query="rankings">
            <template #loading>
              <Skeleton decorative class="h-8 w-48" />
            </template>
            <template #error />
            <template #empty />
            <template #default="{ data }">
              <UButton
                variant="outline"
                :disabled="state.busy"
                @click="run('check-ranks', scope, invalidate)"
              >
                Check now · {{ checkCost(data.length) }}
              </UButton>
            </template>
          </Query>
        </div>
      </GForm>
    </GFrame>
    <Query :query="rankings">
      <template #loading>
        <SeoTable
          id="tracked-keywords"
          title="Tracked keywords"
          :fields="rankFields"
          :rows="[]"
          :skeleton-rows="5"
        />
        <GFrame id="rank-history" inner-class="space-y-4 p-5">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <h2 class="text-lg font-semibold">Rank history</h2>
            <Skeleton decorative class="h-8 w-80 max-w-full" />
          </div>
          <SkeletonChart label="Loading rank history" />
        </GFrame>
      </template>
      <template #empty>
        <GFrame>
          <h2 class="px-5 pt-5 text-lg font-semibold">Tracked keywords</h2>
          <GEmptyState
            title="No tracked keywords"
            description="Add keywords or import them from Search Console."
          />
        </GFrame>
      </template>
      <template #default="{ data }">
        <SeoTable
          id="tracked-keywords"
          title="Tracked keywords"
          :fields="rankFields"
          :rows="data"
          empty="Add keywords or import them from Search Console"
        />
        <SeoRankHistory
          v-if="selected"
          :key="selected"
          :read="history"
        >
          <template #actions>
            <div class="flex flex-wrap gap-2">
              <USelect
                v-model="selected"
                :items="data.map(({ keyword }) => keyword)"
                aria-label="Tracked keyword"
              />
              <UButton
                variant="ghost"
                color="error"
                :disabled="state.busy || !selected"
                @click="
                  run(
                    'remove-tracked-keywords',
                    { ...scope, keywords: [selected] },
                    invalidate,
                  )
                "
              >
                Remove keyword
              </UButton>
            </div>
          </template>
        </SeoRankHistory>
      </template>
    </Query>
  </div>
</template>
