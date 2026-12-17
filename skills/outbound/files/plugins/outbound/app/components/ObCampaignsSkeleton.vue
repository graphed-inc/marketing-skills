<script setup lang="ts">
defineProps<{ detail?: boolean }>();
</script>

<template>
  <div
    class="space-y-5"
    role="status"
    aria-label="Loading campaigns"
    aria-busy="true"
  >
    <GFrame v-if="detail" inner-class="p-3">
      <SkeletonText decorative :lines="2" />
    </GFrame>
    <div class="grid grid-cols-3 gap-2 sm:gap-4" aria-hidden="true">
      <SkeletonStat v-for="tile in 3" :key="tile" />
    </div>
    <ObTableSkeleton
      aria-hidden="true"
      :columns="7"
      :rows="detail ? 1 : 5"
      label="Loading campaign activity"
      class="[&_table]:min-w-[48rem]"
      :row-height="72"
    />
    <div v-if="detail" class="flex flex-wrap gap-2">
      <Skeleton v-for="link in 4" :key="link" decorative class="h-9 w-28" />
    </div>
  </div>
</template>
