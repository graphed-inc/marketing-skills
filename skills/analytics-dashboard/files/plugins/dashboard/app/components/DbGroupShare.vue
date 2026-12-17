<script setup lang="ts">
import type { GChart } from "#components";
import { computed, ref } from "vue";
import { compact } from "../../format";
import type { Group } from "../../series";
import { useDashboardChartColors } from "../composables/useDashboardChartColors";

const props = defineProps<{ groups: Group[]; label: string }>();
const element = ref<HTMLElement | null>(null);
const colors = useDashboardChartColors(element);
type Option = InstanceType<typeof GChart>["$props"]["option"];
const option = computed<Option>(() => ({
  color: colors.value?.palette,
  tooltip: {
    trigger: "item",
    renderMode: "richText",
    confine: true,
    valueFormatter: (value) => compact(Number(value)),
  },
  series: [
    {
      type: "pie",
      radius: ["61%", "82%"],
      label: { show: false },
      data: props.groups.map(({ label, value }) => ({ name: label, value })),
    },
  ],
}));
</script>

<template>
  <div
    ref="element"
    class="grid min-w-0 items-center sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]"
  >
    <GChart :option="option" :label="label" :height="230" />
    <ul class="min-w-0 space-y-2 pb-4 text-sm">
      <li
        v-for="({ label: name, value }, index) in groups"
        :key="index"
        class="flex min-w-0 items-center gap-2"
      >
        <span
          class="size-2 shrink-0 rounded-full"
          :style="{ backgroundColor: colors?.palette[index] }"
        />
        <span class="min-w-0 grow truncate text-ink/65" :title="name">{{
          name
        }}</span>
        <span class="tabular-nums">{{ compact(value) }}</span>
      </li>
    </ul>
  </div>
</template>
