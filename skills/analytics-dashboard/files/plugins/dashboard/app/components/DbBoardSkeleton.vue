<script setup lang="ts">
defineProps<{ preview?: boolean }>();
</script>

<template>
  <div class="min-w-0 space-y-4">
    <div class="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,3fr)]">
      <section
        role="status"
        aria-label="Loading period summary"
        aria-busy="true"
        class="flex min-w-0 flex-col justify-between rounded-[14px] border border-ink/10 bg-paper p-4 sm:p-5"
      >
        <div>
          <SkeletonText :lines="1" last-width="6rem" decorative />
          <Skeleton class="mt-1 h-10 w-20" decorative />
          <Skeleton class="mt-3 h-12 w-full" decorative />
        </div>
        <div class="mt-3 grid grid-cols-2 gap-2 border-t border-ink/10 pt-3">
          <SkeletonText :lines="2" decorative />
          <SkeletonText :lines="2" decorative />
        </div>
      </section>
      <DbChartCard title="Daily trend">
        <SkeletonChart :height="218" label="Loading daily trend" />
      </DbChartCard>
    </div>
    <template v-if="!preview">
      <DbChartCard
        class="pb-2"
        title="Calendar heatmap"
        description="Activity by day. Empty cells have no recorded rows."
      >
        <SkeletonChart
          class="mt-2"
          :height="186"
          label="Loading calendar heatmap"
        />
      </DbChartCard>
      <div class="grid min-w-0 gap-4 lg:grid-cols-2">
        <DbChartCard title="Weekday totals">
          <SkeletonChart :height="196" label="Loading weekday totals" />
        </DbChartCard>
        <DbChartCard
          title="Daily distribution"
          description="Number of active days in each value bucket."
        >
          <SkeletonChart :height="176" label="Loading daily distribution" />
        </DbChartCard>
      </div>
    </template>
  </div>
</template>
