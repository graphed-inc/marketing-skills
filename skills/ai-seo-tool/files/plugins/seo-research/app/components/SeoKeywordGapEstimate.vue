<script setup lang="ts">
import type { SeoKeywordGapCountsQuery } from "../composables/useSeoReports";
import { formatCreditEstimate } from "../../ai-cost";
import { gapInput } from "../../inputs";
import { rankedKeywordSampleSize } from "../../keywords";
import { keywordGapEstimate } from "../../setup-shared";

const props = defineProps<{
  counts: SeoKeywordGapCountsQuery;
  barrierTop: number;
  domain?: string;
  competitors: string[];
}>();
const cost = (keywordCounts: Record<string, number>) => {
  const top = gapInput.shape.barrierTop.safeParse(props.barrierTop);
  return top.success
    ? formatCreditEstimate(
        keywordGapEstimate(props.competitors, top.data, {
          ownKeywordCount: props.domain
            ? keywordCounts[props.domain]
            : undefined,
          competitorKeywordCounts: keywordCounts,
        }),
      )
    : "";
};
</script>

<template>
  <Query :query="counts" loading="spinner">
    <template #default="{ data }">
      <p v-if="cost(data)" class="text-sm text-muted">
        Estimated cost {{ cost(data) }} before cache savings.
        <span v-if="!domain || data[domain] === undefined">
          A second sample is charged only if the site ranks for more than
          {{ rankedKeywordSampleSize.toLocaleString("en-US") }} matching
          keywords.
        </span>
      </p>
    </template>
  </Query>
</template>
