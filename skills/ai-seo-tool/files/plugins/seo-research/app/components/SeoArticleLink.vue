<script setup lang="ts">
import type { RouteLocationRaw } from "vue-router";

defineProps<{ to: RouteLocationRaw; keyword: string }>();
</script>

<template>
  <UButton
    :to="to"
    size="sm"
    variant="outline"
    class="whitespace-nowrap"
    :aria-label="`Write article: ${keyword}`"
  >
    Write article
  </UButton>
</template>
