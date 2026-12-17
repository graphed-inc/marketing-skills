<script setup lang="ts">
import { PAGE_SIZE } from "../../model-shared";

const props = defineProps<{
  page: number;
  layout?: { inputs: number; columns: number; rows: number };
}>();

const inputs = computed(() => props.layout?.inputs ?? 2);
const columns = computed(() => inputs.value + (props.layout?.columns ?? 2));
const rows = computed(() =>
  props.layout
    ? Math.max(
        0,
        Math.min(PAGE_SIZE, props.layout.rows - props.page * PAGE_SIZE),
      )
    : PAGE_SIZE,
);
</script>

<template>
  <div
    class="min-w-0 space-y-5"
    role="status"
    aria-label="Loading sheet"
    aria-busy="true"
  >
    <div class="flex flex-wrap items-end justify-between gap-5">
      <div class="space-y-4">
        <Skeleton class="h-10 w-52" decorative />
        <Skeleton class="h-6 w-28" decorative />
      </div>
      <Skeleton class="h-8 w-28" decorative />
    </div>
    <GFrame inner-class="min-w-0 overflow-hidden">
      <div
        class="flex flex-wrap items-center gap-x-4 gap-y-3 border-b border-ink/10 px-3 py-3 sm:justify-between sm:px-5"
      >
        <div class="flex flex-wrap gap-2">
          <Skeleton
            v-for="width in [90, 70, 87, 82, 85]"
            :key="width"
            class="h-7"
            :style="{ width: width + 'px' }"
            decorative
          />
        </div>
        <Skeleton class="h-4 w-40" decorative />
      </div>
      <div
        v-if="columns > 1"
        class="border-b border-ink/10 px-3 py-2 sm:hidden"
      >
        <Skeleton class="h-4 w-48" decorative />
      </div>
      <div
        v-if="columns || rows"
        class="max-h-[min(64vh,670px)] overflow-hidden"
      >
        <table
          aria-hidden="true"
          class="w-full min-w-max border-separate border-spacing-0"
        >
          <thead>
            <tr>
              <td
                class="w-[61px] min-w-[61px] border-r border-b border-ink/10 p-2"
              >
                <Skeleton class="size-3.5" decorative />
              </td>
              <td
                v-for="column in columns"
                :key="column"
                class="border-r border-b border-ink/10 px-3 py-2.5"
                :class="
                  column === 1 && inputs
                    ? 'w-[135px] min-w-[135px] sm:w-[166px] sm:min-w-[166px]'
                    : 'w-[166px] min-w-[166px]'
                "
              >
                <SkeletonText :lines="2" decorative />
              </td>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in rows" :key="row" class="h-10">
              <td class="border-r border-b border-ink/10 p-2">
                <Skeleton class="h-3 w-8" decorative />
              </td>
              <td
                v-for="column in columns"
                :key="column"
                class="border-r border-b border-ink/10 px-3"
              >
                <Skeleton class="h-3 w-3/4" decorative />
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-if="rows === 0" class="p-6">
        <SkeletonText :lines="3" decorative />
      </div>
      <div
        class="flex flex-wrap items-center justify-between gap-3 border-t border-ink/10 px-4 py-3"
      >
        <Skeleton class="h-5 w-28" decorative />
        <div class="flex gap-2">
          <Skeleton class="h-6 w-16" decorative />
          <Skeleton class="h-6 w-12" decorative />
        </div>
      </div>
    </GFrame>
  </div>
</template>
