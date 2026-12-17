<template>
  <div role="status" aria-label="Loading threads" aria-busy="true">
    <div
      v-for="row in 5"
      :key="row"
      class="space-y-1 border-b border-ink/10 px-4 py-3"
    >
      <div class="flex justify-between gap-2">
        <SkeletonText decorative :lines="1" last-width="100%" class="w-1/2" />
        <Skeleton decorative class="h-3 w-12" />
      </div>
      <SkeletonText decorative :lines="2" />
      <Skeleton decorative class="h-3 w-20" />
    </div>
  </div>
</template>
