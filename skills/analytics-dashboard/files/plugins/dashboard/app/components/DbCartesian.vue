<script setup lang="ts">
import type { GChart } from "#components";
import { computed } from "vue";
import { compact } from "../../format";

const props = defineProps<{
  label: string;
  labels: string[];
  values: number[];
  kind: "line" | "area" | "bar" | "horizontal";
  height?: number;
}>();
type Option = InstanceType<typeof GChart>["$props"]["option"];

const option = computed<Option>(() => {
  const horizontal = props.kind === "horizontal";
  const bar = horizontal || props.kind === "bar";
  const category = {
    type: "category" as const,
    data: props.labels,
    axisLabel: {
      hideOverlap: true,
      width: horizontal ? 90 : undefined,
      overflow: "truncate" as const,
    },
  };
  const value = { type: "value" as const, axisLabel: { formatter: compact } };
  return {
    grid: { top: 20, left: horizontal ? 100 : 42, bottom: 34, right: 15 },
    tooltip: {
      trigger: "axis",
      renderMode: "richText",
      confine: true,
      valueFormatter: (value) => compact(Number(value)),
    },
    xAxis: horizontal ? value : category,
    yAxis: horizontal ? { ...category, inverse: true } : value,
    series: [
      {
        name: props.label,
        type: bar ? "bar" : "line",
        data: props.values,
        barMaxWidth: 34,
        ...(bar
          ? {
              itemStyle: {
                borderRadius: horizontal ? [0, 4, 4, 0] : [4, 4, 0, 0],
              },
            }
          : {
              smooth: 0.28,
              showSymbol: props.values.length <= 7,
              symbolSize: 6,
              lineStyle: { width: 2.5 },
            }),
        ...(props.kind === "area" ? { areaStyle: { opacity: 0.16 } } : {}),
      },
    ],
  };
});
</script>

<template>
  <GChart :option="option" :label="label" :height="height ?? 238" />
</template>
