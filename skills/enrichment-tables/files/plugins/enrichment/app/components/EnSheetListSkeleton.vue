<script setup lang="ts">
defineProps<{ label: string }>();
</script>

<template>
  <div role="status" :aria-label="label" aria-busy="true">
    <div
      v-for="row in 3"
      :key="row"
      class="flex items-center justify-between gap-4 border-b border-ink/10 px-5 py-4 last:border-b-0 sm:px-6"
    >
      <div class="flex min-w-0 items-center gap-3">
        <Skeleton class="h-10 w-8 shrink-0" decorative />
        <Skeleton class="h-4 w-28" decorative />
        <Skeleton class="h-5 w-14 shrink-0 rounded-full" decorative />
      </div>
      <Skeleton class="h-4 w-12 shrink-0" decorative />
    </div>
  </div>
</template>
