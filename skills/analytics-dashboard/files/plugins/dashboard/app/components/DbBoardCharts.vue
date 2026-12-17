<script setup lang="ts">
import { computed } from "vue";
import { compact, shortDay } from "../../format";
import { addDays, boardLayout, type BoardData } from "../../series";

const props = defineProps<{
  data: Extract<BoardData, { status: "ready" }>;
  preview?: boolean;
}>();
const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const series = computed(() => props.data.series);
const share = computed(() => series.value.donut);

const calendar = computed(() =>
  series.value.calendar.map((week) => ({
    label: shortDay(week.cells[0]?.day ?? ""),
    cells: week.cells.map(({ day, value }) => ({
      label: shortDay(day),
      value,
    })),
  })),
);

const groupNames = computed(() =>
  props.data.groups.slice(0, 6).map(({ label }) => label),
);
const matrix = computed(() => {
  const { start, end, matrix: points } = props.data;
  const lookup = new Map(
    points.map(({ week, label, value }) => [
      JSON.stringify([week, label]),
      value,
    ]),
  );
  const monday = addDays(
    start,
    -((new Date(`${start}T00:00:00Z`).getUTCDay() + 6) % 7),
  );
  const weeks = [];
  for (let week = monday; week <= end; week = addDays(week, 7)) {
    weeks.push({
      label: shortDay(week),
      cells: groupNames.value.map((label) => ({
        label: `${label} · ${shortDay(week)}`,
        value: lookup.get(JSON.stringify([week, label])) ?? null,
      })),
    });
  }
  return weeks;
});
const hourly = computed(() => {
  const values = new Map(
    props.data.hourly.map(({ weekday, hour, value }) => [
      weekday * 24 + hour,
      value,
    ]),
  );
  return Array.from({ length: 24 }, (_, hour) => ({
    label: `${hour}:00`,
    cells: days.map((day, index) => ({
      label: `${day} ${hour}:00`,
      value: values.get((index + 1) * 24 + hour) ?? null,
    })),
  }));
});
const delta = computed(() =>
  props.data.delta === null
    ? "—"
    : new Intl.NumberFormat("en-US", {
        style: "percent",
        maximumFractionDigits: 0,
        signDisplay: "exceptZero",
      }).format(props.data.delta),
);
const groupLabel = computed(() =>
  props.data.config.groupBy?.replaceAll("_", " "),
);
const metric = computed(() => {
  if (props.data.config.measure.kind === "count") return "Rows";
  const name = props.data.config.measure.column;
  return /(?:revenue|sales)/i.test(name)
    ? "Revenue"
    : name.replaceAll("_", " ");
});
</script>

<template>
  <div class="min-w-0 space-y-4">
    <div class="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,3fr)]">
      <section
        class="flex min-w-0 flex-col justify-between rounded-[14px] border border-ink/10 bg-paper p-4 sm:p-5"
        aria-label="Period summary"
      >
        <div>
          <p class="text-sm text-ink/65">Window total</p>
          <p
            class="mt-1 text-4xl font-semibold tracking-tight tabular-nums"
            :title="String(data.total)"
          >
            {{ compact(data.total) }}
          </p>
          <Sparkline
            class="mt-3"
            :values="series.sparkline"
            label="Window total sparkline"
          />
        </div>
        <dl
          class="mt-3 grid grid-cols-2 gap-2 border-t border-ink/10 pt-3 text-sm"
        >
          <div>
            <dt class="text-ink/55">Prior period</dt>
            <dd
              class="font-semibold tabular-nums"
              :title="String(data.previous)"
            >
              {{ compact(data.previous) }}
            </dd>
          </div>
          <div>
            <dt class="text-ink/55">Change</dt>
            <dd
              class="font-semibold tabular-nums"
              :class="
                data.delta === null
                  ? 'text-ink/65'
                  : data.delta < 0
                    ? 'text-ember-ink'
                    : 'text-success'
              "
            >
              {{ delta }}
            </dd>
          </div>
        </dl>
      </section>
      <DbChartCard title="Daily trend">
        <DbCartesian
          label="Daily trend"
          :labels="data.daily.map(({ day }) => shortDay(day))"
          :values="series.sparkline"
          :kind="boardLayout(data.config) === 'A' ? 'line' : 'area'"
          :height="218"
        />
      </DbChartCard>
    </div>

    <template v-if="!preview">
      <DbChartCard
        class="pb-2"
        title="Calendar heatmap"
        description="Activity by day. Empty cells have no recorded rows."
      >
        <DbHeatmap label="Calendar heatmap" :columns="calendar" :rows="days" />
      </DbChartCard>
      <div class="grid min-w-0 gap-4 lg:grid-cols-2">
        <DbChartCard title="Weekday totals">
          <DbCartesian
            label="Weekday totals"
            kind="bar"
            :labels="series.weekday.map(({ label }) => label)"
            :values="series.weekday.map(({ value }) => value)"
            :height="196"
          />
        </DbChartCard>
        <DbChartCard
          title="Daily distribution"
          description="Number of active days in each value bucket."
        >
          <DbCartesian
            label="Daily distribution"
            kind="bar"
            :labels="
              series.distribution.map(({ start, end }) =>
                start === end
                  ? compact(start)
                  : `${compact(start)}–${compact(end)}`,
              )
            "
            :values="series.distribution.map(({ count }) => count)"
            :height="176"
          />
        </DbChartCard>
      </div>
      <div v-if="data.groups.length" class="grid min-w-0 gap-4 lg:grid-cols-2">
        <DbChartCard v-if="share?.length" :title="`${metric} by ${groupLabel}`">
          <DbGroupShare :groups="share" :label="`${metric} by ${groupLabel}`" />
        </DbChartCard>
        <DbChartCard
          :title="`Top ${groupLabel} groups`"
          :class="{ 'lg:col-span-2': !share?.length }"
        >
          <DbCartesian
            label="Top groups"
            kind="horizontal"
            :labels="data.groups.map(({ label }) => label)"
            :values="data.groups.map(({ value }) => value)"
          />
        </DbChartCard>
      </div>
      <DbChartCard
        v-if="data.matrix.length"
        class="pb-2"
        title="Groups by week"
        description="Weekly activity for the six highest-ranked groups."
      >
        <DbHeatmap
          label="Groups by week"
          :columns="matrix"
          :rows="groupNames"
        />
      </DbChartCard>
      <DbChartCard
        v-else-if="data.hourly.length"
        class="pb-2"
        title="Weekday by hour"
      >
        <DbHeatmap label="Weekday by hour" :columns="hourly" :rows="days" />
      </DbChartCard>
    </template>
  </div>
</template>
