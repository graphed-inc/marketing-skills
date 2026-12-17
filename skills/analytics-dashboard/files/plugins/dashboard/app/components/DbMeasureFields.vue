<script setup lang="ts">
import { watch } from "vue";
import { canGroup } from "../../columns";
import type { Column } from "../../inputs";
import { useDbSourceRefresh } from "../composables/useDbRefresh";
const props = defineProps<{ schema: string; table: string }>();
const draft = defineModel<{
  dateColumn?: string;
  metric?: string;
  groupBy?: string;
  title?: string;
}>({ required: true });
const columns = useDbQuery("columns", () => ({
  schema: props.schema,
  table: props.table,
}));
const result = useQueryState(columns);
const { refresh, pending, refreshFailed } = useDbSourceRefresh(columns, () => ({
  kind: "columns",
  schema: props.schema,
  table: props.table,
}));
const fields = ["Date column", "Measure", "Group by", "Board title"];
const dates = (columns: Column[]) =>
  columns.filter(({ kind }) => kind === "date" || kind === "datetime");
const metrics = (columns: Column[]) =>
  columns.filter(({ kind }) => kind === "measure");
const groups = (columns: Column[]) =>
  columns
    .filter(canGroup)
    .filter(({ name }) => name !== draft.value.dateColumn);

watch(
  result,
  (current) => {
    if (current.state !== "success" || current.data.status !== "ready") return;
    const dateOptions = dates(current.data.columns);
    const metricOptions = metrics(current.data.columns);
    if (draft.value.dateColumn === undefined && dateOptions.length === 1)
      draft.value.dateColumn = dateOptions[0]?.name;
    if (draft.value.metric === undefined && metricOptions.length <= 1)
      draft.value.metric = metricOptions[0]?.name ?? "";
  },
  { immediate: true },
);
watch(
  () => draft.value.dateColumn,
  (dateColumn) => {
    if (draft.value.groupBy === dateColumn) draft.value.groupBy = undefined;
  },
);
const selectClass =
  "min-h-10 min-w-0 rounded-[10px] border border-ink/15 bg-paper px-2.5 focus-visible:outline-2 focus-visible:outline-ember";
</script>

<template>
  <Query :query="columns">
    <template #loading>
      <div
        class="grid gap-4 sm:grid-cols-2"
        role="status"
        aria-busy="true"
        aria-label="Loading columns"
      >
        <div
          v-for="field in fields"
          :key="field"
          class="grid gap-1.5 text-sm font-medium"
        >
          {{ field }}
          <Skeleton
            :class="field === 'Board title' ? 'h-11' : 'h-10'"
            class="rounded-[10px]"
            decorative
          />
        </div>
      </div>
    </template>
    <template #default="{ data }">
      <p v-if="refreshFailed" role="alert" class="mb-2 text-sm text-ink/65">
        Columns could not be refreshed.
        <UButton variant="link" @click="refresh">Try again</UButton>
      </p>
      <div v-if="data.status !== 'ready'" class="space-y-2 text-sm">
        <p role="alert">
          {{
            data.status === "syncing"
              ? "Table not ready. Check the source sync in Graphed."
              : "Warehouse unavailable."
          }}
        </p>
        <UButton variant="outline" :loading="pending" @click="refresh">
          Try again
        </UButton>
      </div>
      <p
        v-else-if="!dates(data.columns).length"
        role="alert"
        class="text-sm text-ember-ink"
      >
        This table has no date column. Choose a different table.
      </p>
      <div v-else class="grid gap-4 sm:grid-cols-2">
        <label class="grid min-w-0 gap-1.5 text-sm font-medium">
          Date column
          <select
            v-model="draft.dateColumn"
            aria-label="Date column"
            :class="selectClass"
          >
            <option :value="undefined" disabled>Choose a date column</option>
            <option
              v-for="item in dates(data.columns)"
              :key="item.name"
              :value="item.name"
            >
              {{ item.name }}
            </option>
          </select>
        </label>
        <label class="grid min-w-0 gap-1.5 text-sm font-medium">
          Measure
          <select
            v-model="draft.metric"
            aria-label="Measure"
            :class="selectClass"
          >
            <option :value="undefined" disabled>Choose a measure</option>
            <option value="">Count rows</option>
            <option
              v-for="item in metrics(data.columns)"
              :key="item.name"
              :value="item.name"
            >
              Sum of {{ item.name }}
            </option>
          </select>
        </label>
        <label class="grid min-w-0 gap-1.5 text-sm font-medium">
          Group by
          <select
            v-model="draft.groupBy"
            aria-label="Group by"
            :class="selectClass"
          >
            <option :value="undefined">None</option>
            <option
              v-for="item in groups(data.columns)"
              :key="item.name"
              :value="item.name"
            >
              {{ item.name }}
            </option>
          </select>
        </label>
        <label class="grid min-w-0 gap-1.5 text-sm font-medium">
          Board title
          <UInput
            v-model="draft.title"
            aria-label="Board title"
            placeholder="e.g. Store revenue"
            maxlength="120"
            class="w-full"
          />
        </label>
      </div>
    </template>
  </Query>
</template>
