<template>
  <div
    class="grid min-w-0 gap-4 lg:grid-cols-[1.25fr_1fr]"
    role="status"
    aria-label="Loading playbook"
    aria-busy="true"
  >
    <GFrame inner-class="space-y-4 p-4 sm:p-5">
      <Skeleton decorative class="h-7 w-44" />
      <div class="space-y-1">
        <Skeleton decorative class="h-5 w-32" />
        <Skeleton decorative class="h-[19rem] w-full" />
      </div>
      <Skeleton decorative class="h-9 w-32" />
    </GFrame>
    <GFrame inner-class="space-y-4 p-4 sm:p-5">
      <div class="space-y-1">
        <Skeleton decorative class="h-7 w-36" />
        <SkeletonText decorative :lines="2" />
      </div>
      <div class="space-y-1">
        <Skeleton decorative class="h-5 w-24" />
        <Skeleton decorative class="h-36 w-full" />
      </div>
      <Skeleton decorative class="h-9 w-36" />
    </GFrame>
  </div>
</template>
