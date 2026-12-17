<script setup lang="ts">
defineProps<{
  title: string;
  empty?: string;
  skeletonRows?: number;
  rows?: { name: string; value: number; accent?: boolean }[];
}>();
</script>

<template>
  <GFrame inner-class="space-y-5 p-4 sm:p-6">
    <h2 class="font-semibold">{{ title }}</h2>
    <div
      v-if="skeletonRows"
      class="space-y-3"
      role="status"
      :aria-label="`Loading ${title.toLowerCase()}`"
      aria-busy="true"
    >
      <div
        v-for="row in skeletonRows"
        :key="row"
        class="grid h-5 grid-cols-[minmax(6.5rem,1fr)_minmax(3rem,2fr)_3.25rem] items-center gap-3"
      >
        <Skeleton decorative class="h-3 w-3/4" />
        <Skeleton decorative class="h-2 w-full" />
        <Skeleton decorative class="ml-auto h-3 w-8" />
      </div>
    </div>
    <ul v-else-if="rows?.length" class="space-y-3">
      <li
        v-for="row in rows"
        :key="row.name"
        class="grid grid-cols-[minmax(6.5rem,1fr)_minmax(3rem,2fr)_3.25rem] items-center gap-3 text-sm"
      >
        <span>{{ row.name }}</span>
        <div
          class="h-2 overflow-hidden rounded-full bg-ink/8"
          aria-hidden="true"
        >
          <div
            class="h-full rounded-full"
            :class="row.accent ? 'bg-ember' : 'bg-ink/45'"
            :style="{ width: `${row.value}%` }"
          />
        </div>
        <span class="text-right font-medium tabular-nums"
          >{{ row.value }}%</span
        >
      </li>
    </ul>
    <p v-else-if="empty" class="text-sm text-muted">{{ empty }}</p>
  </GFrame>
</template>
