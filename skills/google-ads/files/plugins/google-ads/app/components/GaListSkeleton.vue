<script setup lang="ts">
withDefaults(
  defineProps<{ label: string; rows?: number; compact?: boolean }>(),
  {
    rows: 3,
  },
);
</script>

<template>
  <div role="status" aria-busy="true" class="divide-y divide-ink/10">
    <span class="sr-only">{{ label }}</span>
    <div
      v-for="row in rows"
      :key="row"
      class="flex items-center justify-between gap-2 py-3"
    >
      <SkeletonText decorative :lines="compact ? 1 : 2" class="w-1/2" />
      <Skeleton decorative class="h-5 w-20" />
    </div>
  </div>
</template>
