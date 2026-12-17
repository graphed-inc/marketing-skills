<script setup lang="ts">
defineProps<{ label: string }>();
</script>

<template>
  <div class="space-y-4" role="status" :aria-label="label" aria-busy="true">
    <div class="space-y-1">
      <Skeleton class="h-5 w-28" decorative />
      <Skeleton class="h-9 w-full" decorative />
    </div>
    <div class="grid gap-3 sm:grid-cols-2">
      <div v-for="field in 2" :key="field" class="space-y-1">
        <Skeleton class="h-5 w-24" decorative />
        <Skeleton class="h-8 w-full" decorative />
      </div>
    </div>
    <Skeleton class="h-8 w-36" decorative />
  </div>
</template>
