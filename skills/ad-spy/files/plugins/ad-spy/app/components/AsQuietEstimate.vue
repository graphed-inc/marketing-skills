<script setup lang="ts">
import { computed } from "vue";
import type { estimatePull } from "../../budget";
import { credits, estimateText } from "../utils/as-display";

const props = defineProps<{
  estimate: ReturnType<typeof estimatePull>;
  dailyCreditLimit: number;
}>();
const max = computed(() =>
  Math.min(props.dailyCreditLimit, props.estimate.maxCredits),
);
function quietCost(days: number) {
  const total = props.estimate.credits * days;
  return estimateText({
    credits: total,
    toolCredits: props.estimate.toolCredits * days,
    aiCredits: props.estimate.aiCredits * days,
    maxCredits: total,
  });
}
</script>

<template>
  <p class="text-sm font-medium">
    Quiet schedule {{ quietCost(1) }} per day · {{ quietCost(30) }} per month
  </p>
  <p class="text-sm text-muted">
    The quiet estimate includes Meta pagination and assumes no new ads.
  </p>
  <p v-if="estimate.note" class="text-sm text-muted">{{ estimate.note }}</p>
  <p class="text-sm text-muted">
    Up to {{ credits(max) }} credits per day or {{ credits(max * 30) }} per 30
    days, including estimated AI costs on days with new ads.
  </p>
</template>
