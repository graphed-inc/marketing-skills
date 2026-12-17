<script setup lang="ts">
import type { GChart } from "#components";
import { computed, ref } from "vue";
import { compact } from "../../format";
import { useDashboardChartColors } from "../composables/useDashboardChartColors";

export type HeatColumn = {
  label: string;
  cells: { label: string; value: number | null }[];
};
const props = defineProps<{
  label: string;
  columns: HeatColumn[];
  rows: string[];
}>();
const element = ref<HTMLElement | null>(null);
const colors = useDashboardChartColors(element);
const height = computed(() => Math.max(156, props.rows.length * 22 + 32));
const scale = computed(() => {
  const magnitudes = props.columns.flatMap(({ cells }) =>
    cells.flatMap(({ value }) => (value ? [Math.abs(value)] : [])),
  );
  const min = magnitudes.length ? Math.min(...magnitudes) : 0;
  const max = Math.max(min, ...magnitudes);
  return { min, span: max - min };
});
const longLabels = computed(() => props.rows.some((row) => row.length > 3));
type Option = InstanceType<typeof GChart>["$props"]["option"];

function hexChannels(color: string) {
  const hex = color.slice(1);
  const channels =
    hex.length === 3
      ? Array.from(hex, (digit) => digit.repeat(2))
      : (hex.match(/../g) ?? []);
  return channels.map((channel) => Number.parseInt(channel, 16)).join(",");
}

// Each stacked bar is one column of equal-height cells. The actual metric
// is carried in the datum’s label and color.
const option = computed<Option>(() => {
  const theme = colors.value;
  if (!theme) return {};
  const { ink, paper, palette } = theme;
  const positive = hexChannels(palette[0]);
  const negative = hexChannels(palette[1]);
  return {
    grid: { left: 0, right: 0, top: 8, bottom: 27 },
    tooltip: {
      trigger: "item",
      renderMode: "richText",
      confine: true,
      formatter: "{b}",
    },
    xAxis: {
      type: "category",
      data: props.columns.map(({ label }) => label),
      axisLabel: { hideOverlap: true },
    },
    yAxis: { type: "value", min: 0, max: props.rows.length, show: false },
    series: props.rows
      .map((row, index) => ({
        name: row,
        type: "bar" as const,
        stack: "cells",
        barWidth: "100%",
        data: props.columns.map(({ cells }) => {
          const cell = cells[index];
          const value = cell?.value ?? null;
          const { min, span } = scale.value;
          const intensity = span ? (Math.abs(value ?? 0) - min) / span : 0.6;
          const alpha =
            value === null
              ? 0.065
              : value === 0
                ? 0.12
                : 0.26 + 0.74 * intensity;
          const color = value === null ? ink : value < 0 ? negative : positive;
          return {
            name: `${cell?.label ?? row}\n${value === null ? "No data" : compact(value)}`,
            value: 1,
            itemStyle: {
              color: `rgba(${color},${alpha})`,
              borderColor: `rgb(${paper})`,
              borderWidth: props.columns.length > 26 ? 0.5 : 1,
              borderRadius: 3,
            },
          };
        }),
      }))
      .reverse(),
  };
});
</script>

<template>
  <div ref="element" class="mt-2 flex min-w-0 gap-2">
    <div
      aria-hidden="true"
      class="flex shrink-0 flex-col pt-2 pb-[27px] text-[11px] text-ink/65"
      :class="longLabels ? 'w-16 sm:w-24' : 'w-9'"
      :style="{ height: `${height}px` }"
    >
      <span
        v-for="(row, index) in rows"
        :key="index"
        class="flex grow items-center overflow-hidden"
        :title="row"
      >
        <span class="truncate">{{ row }}</span>
      </span>
    </div>
    <GChart
      class="min-w-0 flex-1"
      :label="label"
      :option="option"
      :height="height"
    />
  </div>
</template>
