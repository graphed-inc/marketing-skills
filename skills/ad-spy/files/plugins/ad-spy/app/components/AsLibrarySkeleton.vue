<script setup lang="ts">
withDefaults(defineProps<{ cards?: number; filters?: boolean }>(), {
  cards: 12,
});
</script>

<template>
  <div
    role="status"
    aria-busy="true"
    aria-label="Loading ad library"
    class="space-y-4"
  >
    <GFrame v-if="filters" inner-class="p-4">
      <div class="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
        <div
          v-for="field in 6"
          :key="field"
          class="space-y-1 first:col-span-2 sm:first:col-span-1"
        >
          <Skeleton decorative class="h-5 w-16" />
          <Skeleton decorative class="h-[38px] w-full" />
        </div>
      </div>
    </GFrame>
    <Skeleton decorative class="h-5 w-24" />
    <div class="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
      <div
        v-for="card in cards"
        :key="card"
        class="min-w-0 overflow-hidden rounded-xl border border-ink/10 bg-paper"
      >
        <Skeleton decorative class="aspect-video w-full rounded-none" />
        <div class="grid gap-2.5 p-4">
          <div class="flex gap-1.5">
            <Skeleton decorative class="h-5 w-12 rounded-full" />
            <Skeleton decorative class="h-5 w-14 rounded-full" />
          </div>
          <Skeleton decorative class="h-5 w-24" />
          <Skeleton decorative class="h-[22px] w-3/4" />
          <SkeletonText decorative :lines="2" />
          <Skeleton decorative class="h-5 w-24" />
          <Skeleton decorative class="h-5 w-32 rounded-full" />
          <div class="border-t border-ink/10 pt-2">
            <Skeleton decorative class="h-4 w-2/3" />
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
