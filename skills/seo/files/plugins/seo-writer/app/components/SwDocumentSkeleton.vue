<script setup lang="ts">
defineProps<{ section: "brief" | "draft" }>();
</script>

<template>
  <div
    role="status"
    :aria-label="`Loading ${section}`"
    aria-busy="true"
    class="min-w-0 space-y-4"
  >
    <GFrame inner-class="space-y-3 p-4 sm:p-6">
      <Skeleton decorative class="h-6 w-36" />
      <Skeleton decorative class="h-9 w-3/5" />
      <Skeleton
        decorative
        :class="section === 'brief' ? 'h-6 w-2/3' : 'h-14 w-full max-w-lg'"
      />
    </GFrame>
    <div
      class="grid min-w-0 items-start gap-4"
      :class="
        section === 'brief'
          ? 'xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]'
          : 'xl:grid-cols-[minmax(0,1fr)_minmax(15rem,19rem)]'
      "
    >
      <GFrame
        :inner-class="
          section === 'brief'
            ? 'space-y-3 p-4 sm:p-6'
            : 'space-y-3 p-4 sm:p-7 lg:p-9'
        "
      >
        <Skeleton decorative class="h-7 w-32" />
        <SkeletonText :lines="9" decorative />
      </GFrame>
      <GFrame inner-class="space-y-4 p-4 sm:p-5">
        <Skeleton decorative class="h-6 w-40" />
        <SkeletonText :lines="5" decorative />
      </GFrame>
    </div>
  </div>
</template>
