<script setup lang="ts">
import type { Brief } from "../../brief-shared";

defineProps<{ outline: Brief["outline"] }>();
</script>

<template>
  <ol class="divide-y divide-ink/10">
    <li
      v-for="({ h2, h3 }, index) in outline"
      :key="index"
      class="flex gap-3 py-3"
    >
      <span
        aria-hidden="true"
        class="w-6 shrink-0 text-right text-sm font-semibold text-ember-ink tabular-nums"
        >{{ index + 1 }}</span
      >
      <div class="min-w-0">
        <div class="font-medium wrap-anywhere text-highlighted">{{ h2 }}</div>
        <ul
          v-if="h3.length"
          class="mt-1 list-disc space-y-1 pl-5 text-sm wrap-anywhere text-muted"
        >
          <li v-for="heading in h3" :key="heading">{{ heading }}</li>
        </ul>
      </div>
    </li>
  </ol>
</template>
