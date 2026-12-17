<script setup lang="ts">
import { swSections, type SwSection } from "../utils/sw-data";

defineProps<{ section: SwSection }>();
</script>

<template>
  <div
    role="status"
    aria-label="Opening Articles"
    aria-busy="true"
    class="space-y-5"
  >
    <div
      class="grid grid-cols-3 gap-x-2 border-b border-ink/10 sm:flex sm:flex-wrap"
    >
      <div
        v-for="item in swSections"
        :key="item.id"
        class="px-2 py-2.5 sm:px-4"
      >
        <Skeleton decorative class="mx-auto h-5 w-12" />
      </div>
    </div>
    <GPageHeader :title="section.label" :description="section.description">
      <template #actions><Skeleton decorative class="h-9 w-40" /></template>
    </GPageHeader>
    <template v-if="section.id === 'queue'">
      <GFrame inner-class="p-4 sm:p-5">
        <Skeleton decorative class="h-14 w-full sm:max-w-md" />
      </GFrame>
      <SwQueueSkeleton />
    </template>
    <SwDocumentSkeleton
      v-else-if="section.id === 'brief' || section.id === 'draft'"
      :section="section.id"
    />
    <div v-else-if="section.id === 'usage'" class="grid gap-3 sm:grid-cols-3">
      <SkeletonStat v-for="tile in 3" :key="tile" />
    </div>
    <GFrame v-else inner-class="p-4 sm:p-5">
      <SkeletonTable v-if="section.id === 'pages'" :columns="3" />
      <SkeletonText v-else :lines="6" decorative />
    </GFrame>
  </div>
</template>
