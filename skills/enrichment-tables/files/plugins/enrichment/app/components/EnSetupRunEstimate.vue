<script setup lang="ts">
import type { JsonObject } from "../../model-shared";
import { enQuote, type EnQuote } from "../composables/useEnActions";

const props = defineProps<{ input: JsonObject; busy: boolean }>();
const emit = defineEmits<{ confirm: [quote: EnQuote] }>();
const estimate = useQuery(
  "enrichment/queries/run-estimate",
  () => props.input,
  enQuote,
  {
    awaitInitial: false,
  },
);
</script>

<template>
  <Query :query="estimate">
    <template #loading>
      <div
        class="space-y-4"
        role="status"
        aria-label="Loading enrichment estimate"
        aria-busy="true"
      >
        <div class="rounded-xl border border-ink/10 p-4">
          <Skeleton class="h-5 w-40" decorative />
        </div>
        <Skeleton class="h-5 w-44" decorative />
        <Skeleton class="h-8 w-20" decorative />
      </div>
    </template>
    <template #default="{ data, refreshing }">
      <div class="rounded-xl border border-ink/10 p-4 text-sm text-muted">
        <span class="font-medium text-ink">{{ data.count }} rows</span>
        · {{ data.perRow.label }} per row
      </div>
      <p class="font-medium">Estimated cost {{ data.total.label }}</p>
      <UButton
        :loading="busy"
        :disabled="refreshing"
        @click="emit('confirm', data)"
      >
        Yes, run
      </UButton>
    </template>
  </Query>
</template>
