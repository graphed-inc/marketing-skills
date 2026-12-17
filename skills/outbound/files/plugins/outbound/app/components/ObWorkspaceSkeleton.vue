<script setup lang="ts">
import { sections } from "../../domain-shared";

defineProps<{
  section: (typeof sections)[number]["id"];
  detail?: boolean;
  bodyOnly?: boolean;
  label?: string;
}>();
</script>

<template>
  <div class="mx-auto w-full max-w-7xl min-w-0 space-y-5">
    <div
      v-if="!bodyOnly"
      class="space-y-5"
      role="status"
      :aria-label="label ?? 'Loading Outbound'"
      aria-busy="true"
    >
      <div class="flex justify-between gap-3">
        <div class="space-y-2">
          <Skeleton decorative class="h-9 w-40" />
          <Skeleton
            v-if="section === 'campaigns' && !detail"
            decorative
            class="h-5 w-64 max-w-full"
          />
        </div>
        <Skeleton
          v-if="section === 'campaigns' && !detail"
          decorative
          class="h-9 w-32"
        />
      </div>
      <div class="flex flex-wrap gap-2 border-b border-ink/10 pb-2">
        <Skeleton
          v-for="item in sections"
          :key="item.id"
          decorative
          class="h-9 w-[4.5rem]"
        />
      </div>
    </div>

    <ObCampaignsSkeleton v-if="section === 'campaigns'" :detail="detail" />
    <div v-else-if="section === 'unibox'" class="space-y-4">
      <div class="flex flex-wrap gap-3" aria-hidden="true">
        <Skeleton
          v-for="field in 3"
          :key="field"
          decorative
          class="h-14 w-40"
        />
      </div>
      <GFrame inner-class="overflow-hidden">
        <div
          class="grid min-w-0 lg:min-h-[34rem] lg:grid-cols-[minmax(17rem,0.85fr)_minmax(0,1.6fr)]"
        >
          <section class="min-w-0 border-ink/10 lg:border-r">
            <div class="border-b border-ink/10 bg-ink/2 px-4 py-3">
              <Skeleton decorative class="h-5 w-20" />
            </div>
            <ObUniboxSkeleton />
          </section>
          <div class="hidden bg-ink/2 lg:block" />
        </div>
      </GFrame>
    </div>
    <div v-else-if="section === 'playbooks'" class="space-y-4">
      <Skeleton decorative class="h-14 w-72 max-w-full" />
      <Skeleton decorative class="h-16 w-full" />
      <ObPlaybookSkeleton />
    </div>
    <div
      v-else-if="section === 'settings'"
      class="grid min-w-0 items-start gap-5 xl:grid-cols-[1fr_1.3fr]"
    >
      <GFrame inner-class="space-y-4 p-4 sm:p-5">
        <SkeletonText :lines="3" label="Loading connection settings" />
        <Skeleton decorative class="h-20 w-full" />
        <Skeleton
          v-for="field in 3"
          :key="field"
          decorative
          class="h-14 w-full"
        />
        <Skeleton decorative class="h-28 w-full" />
        <Skeleton decorative class="h-9 w-28" />
      </GFrame>
      <div class="space-y-3">
        <SkeletonText decorative :lines="1" class="w-48" />
        <SkeletonCard :lines="4" label="Loading campaign reply modes" />
      </div>
    </div>
    <div v-else class="space-y-4">
      <SkeletonText decorative :lines="1" class="w-64 max-w-full" />
      <div v-if="section === 'usage'" class="grid max-w-lg grid-cols-2 gap-3">
        <SkeletonStat v-for="tile in 2" :key="tile" />
      </div>
      <div v-else class="flex flex-wrap gap-3" aria-hidden="true">
        <Skeleton v-if="section === 'leads'" decorative class="h-14 w-64" />
        <Skeleton decorative class="h-14 w-60" />
      </div>
      <ObTableSkeleton
        :columns="section === 'sends' ? 5 : 4"
        :label="'Loading ' + section"
        :class="
          section === 'sends'
            ? '[&_table]:min-w-[45rem]'
            : section === 'leads'
              ? '[&_table]:min-w-[42rem]'
              : '[&_table]:min-w-[32rem]'
        "
        :row-height="section === 'sends' ? 72 : section === 'leads' ? 64 : 52"
      />
    </div>
  </div>
</template>
