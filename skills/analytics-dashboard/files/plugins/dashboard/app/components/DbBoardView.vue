<script setup lang="ts">
import { computed } from "vue";
import type { BoardConfig, BoardSelection } from "../../inputs";
import { shortDay } from "../../format";
import { addDays, isDay, readWindow, type Window } from "../../series";
import { useDbBoardRefresh } from "../composables/useDbRefresh";

const props = defineProps<{
  config: BoardConfig;
  board: ReturnType<typeof useDbQuery<"board">>;
  selection: () => BoardSelection | undefined;
  routeDates?: Window;
}>();
const emit = defineEmits<{ edit: [] }>();
const route = useRoute();
const router = useRouter();
const presets = { "7d": 7, "30d": 30, "90d": 90, "12m": 365 } as const;
type Preset = keyof typeof presets;
type Period = { preset: Preset | "custom"; start?: string; end?: string };
const defaultRange = computed(() => props.config.defaultRange);
const fallback = computed<Preset | "custom">(() => {
  if (defaultRange.value === 7) return "7d";
  if (defaultRange.value === 30) return "30d";
  if (defaultRange.value === 90) return "90d";
  if (defaultRange.value === 365) return "12m";
  return "custom";
});

const boardState = useQueryState(props.board);
const range = computed(() => {
  const current = boardState.value;
  return (
    props.routeDates ??
    (current.state === "success" && current.data.status !== "missing"
      ? { start: current.data.start, end: current.data.end }
      : undefined)
  );
});

const period = computed<Period>({
  get() {
    const { preset, start, end } = route.query;
    if (
      preset === "7d" ||
      preset === "30d" ||
      preset === "90d" ||
      preset === "12m"
    )
      return { preset };
    if (start || end || fallback.value === "custom")
      return { preset: "custom", ...range.value };
    return { preset: fallback.value };
  },
  set(next) {
    const today = new Date().toISOString().slice(0, 10);
    const end = next.preset === "custom" ? next.end : today;
    const start =
      next.preset === "custom"
        ? next.start
        : addDays(today, 1 - presets[next.preset]);
    if (!start || !end || !isDay(start) || !isDay(end) || start > end) return;
    const window = readWindow(defaultRange.value, start, end);
    void router.push({
      query: { ...route.query, ...window, preset: next.preset },
    });
  },
});

const { refresh, pending, refreshFailed } = useDbBoardRefresh(
  props.board,
  props.selection,
);
const detail = computed(() => {
  const { schema, table, dateColumn, measure, groupBy } = props.config;
  const metric =
    measure.kind === "sum" ? `Sum of ${measure.column}` : "Count of rows";
  return `${metric} by ${dateColumn}${groupBy ? `, grouped by ${groupBy}` : ""} in ${schema}.${table}`;
});
</script>

<template>
  <section class="min-w-0 space-y-4">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div class="min-w-0">
        <h2 class="break-words text-2xl font-semibold tracking-tight">
          {{ config.title }}
        </h2>
        <p class="mt-1 break-words text-sm text-ink/55">{{ detail }}</p>
      </div>
      <UButton variant="outline" color="neutral" @click="emit('edit')">
        Edit board
      </UButton>
    </div>
    <div
      class="flex flex-wrap items-center justify-between gap-2 border-y border-ink/10 py-2"
    >
      <PeriodPicker
        v-model="period"
        class="relative [&_details]:static [&_form]:left-0 sm:[&_details]:relative sm:[&_form]:right-0 sm:[&_form]:left-auto"
      />
      <p v-if="range" class="text-sm text-ink/55">
        {{ shortDay(range.start) }} – {{ shortDay(range.end) }},
        {{ range.end.slice(0, 4) }}
      </p>
    </div>
    <Query :query="board">
      <template #loading><DbBoardSkeleton /></template>
      <template #default="{ data, refreshing }">
        <div :aria-busy="refreshing || pending">
          <DbBoardFreshness
            v-if="data.status !== 'missing'"
            :as-of="data.asOf"
            :failed="refreshFailed"
            @retry="refresh"
          />
          <DbBoardResult :data="data" @retry="refresh" />
        </div>
      </template>
    </Query>
  </section>
</template>
