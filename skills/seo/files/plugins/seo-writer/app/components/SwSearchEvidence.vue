<script setup lang="ts">
import type { SearchEvidence } from "../../inputs";
import { webUrl } from "../utils/sw-data";
import { searchDates, searchNumbers } from "../utils/sw-search";

defineProps<{ evidence: SearchEvidence }>();
</script>

<template>
  <div class="space-y-0.5 text-xs text-muted">
    <p>{{ searchNumbers(evidence).join(" · ") }}</p>
    <p>{{ searchDates(evidence) }}</p>
    <p v-if="evidence.page" class="wrap-anywhere">
      Ranking page:
      <a
        v-if="webUrl(evidence.page)"
        :href="webUrl(evidence.page)"
        target="_blank"
        rel="noopener noreferrer"
        class="text-ember-ink underline"
        >{{ evidence.page }}</a
      >
      <template v-else>{{ evidence.page }}</template>
    </p>
  </div>
</template>
