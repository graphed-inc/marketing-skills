<template>
  <div class="space-y-8" aria-busy="true" role="status">
    <span class="sr-only">Loading dashboard</span>
    <div aria-hidden="true" class="space-y-8">
      <div class="grid gap-4 sm:grid-cols-3">
        <SkeletonStat v-for="stat in 3" :key="stat" delta sparkline />
      </div>
      <GFrame inner-class="p-4 sm:p-6">
        <div class="mb-4 space-y-2">
          <Skeleton decorative class="h-5 w-40" />
          <Skeleton decorative class="h-4 w-52" />
        </div>
        <SkeletonChart />
      </GFrame>
      <div class="grid items-start gap-8 lg:grid-cols-2">
        <GFrame>
          <div class="space-y-2 p-5 pb-1">
            <Skeleton decorative class="h-5 w-48" />
            <Skeleton decorative class="h-4 w-40" />
          </div>
          <SkeletonTable :columns="2" :rows="5" />
        </GFrame>
        <GFrame inner-class="space-y-4 p-5">
          <SkeletonText decorative :lines="2" />
          <div v-for="field in 2" :key="field" class="space-y-2">
            <Skeleton decorative class="h-3 w-28" />
            <Skeleton decorative class="h-9 w-full" />
          </div>
          <Skeleton decorative class="h-9 w-24" />
        </GFrame>
      </div>
    </div>
  </div>
</template>
