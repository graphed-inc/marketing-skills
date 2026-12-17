<script setup lang="ts">
defineProps<{
  columns: number;
  label: string;
  rows?: number;
  rowHeight?: number;
}>();
</script>

<template>
  <GFrame inner-class="overflow-hidden">
    <div class="overflow-x-auto">
      <SkeletonTable
        :columns="columns"
        :label="label"
        :rows="rows ?? 5"
        class="[&_table]:w-full [&_td]:h-(--ob-table-row-height)"
        :style="{ '--ob-table-row-height': (rowHeight ?? 52) + 'px' }"
      />
    </div>
  </GFrame>
</template>
