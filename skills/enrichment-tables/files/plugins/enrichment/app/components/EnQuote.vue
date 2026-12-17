<script setup lang="ts">
import type { EnQuote } from "../composables/useEnActions";
defineProps<{ quote: EnQuote; auto?: boolean; unit?: string }>();
</script>

<template>
  <div class="space-y-2 rounded-xl border border-ember/25 bg-ember/5 p-4">
    <p class="text-lg font-semibold tabular-nums">
      {{ auto ? quote.perRow.label : quote.total.label }}
    </p>
    <p v-if="auto" class="text-sm text-muted">
      Estimated per new or changed row. Your daily limit still applies.
    </p>
    <p v-else class="text-sm text-muted">
      {{ quote.count }} {{ unit || "rows" }} · {{ quote.perRow.label }} per
      {{ unit ? "result" : "row" }}
    </p>
  </div>
</template>
