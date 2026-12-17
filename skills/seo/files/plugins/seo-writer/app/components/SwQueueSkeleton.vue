<script setup lang="ts">
import {
  queueColumns,
  queueColumnLayout,
  queueRowLayout,
} from "../utils/sw-queue-layout";
</script>

<template>
  <GFrame inner-class="p-0">
    <div
      role="status"
      aria-label="Loading keyword queue"
      aria-busy="true"
      class="divide-y divide-ink/10"
    >
      <div :class="queueColumnLayout" class="hidden gap-3 px-5 py-3 lg:grid">
        <Skeleton
          v-for="column in queueColumns"
          :key="column"
          decorative
          class="h-4 w-4/5"
        />
      </div>
      <div
        v-for="row in 5"
        :key="row"
        :class="[queueRowLayout, queueColumnLayout]"
      >
        <div class="col-span-2 lg:col-span-1">
          <Skeleton decorative class="h-6 w-2/3" />
        </div>
        <div class="col-span-2 space-y-1 lg:col-span-1">
          <Skeleton decorative class="h-4 w-4/5" />
          <Skeleton decorative class="h-4 w-1/2" />
        </div>
        <Skeleton decorative class="h-7 w-14" />
        <Skeleton decorative class="h-6 w-16 rounded-full" />
        <div class="col-span-2 flex gap-1.5 lg:col-span-1">
          <Skeleton
            v-for="action in 3"
            :key="action"
            decorative
            class="h-7 w-14"
          />
        </div>
      </div>
    </div>
  </GFrame>
</template>
