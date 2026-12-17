<script setup lang="ts">
import type { DbResult } from "../composables/useDbQuery";
import { useDbSourceRefresh } from "../composables/useDbRefresh";

const props = defineProps<{ schema: string }>();
const table = defineModel<string>();
const sources = useDbQuery("sources");
const { refresh, pending, refreshFailed } = useDbSourceRefresh(sources, () => ({
  kind: "sources",
}));

function tables(data: DbResult<"sources">) {
  return (
    data.sources.find(({ schema }) => schema === props.schema)?.tables ?? []
  );
}
</script>

<template>
  <Query :query="sources">
    <template #loading>
      <div class="grid gap-1.5 text-sm font-medium">
        Table
        <Skeleton class="h-10 w-full rounded-[10px]" label="Loading tables" />
      </div>
    </template>
    <template #default="{ data }">
      <p v-if="refreshFailed" role="alert" class="text-sm text-ink/65">
        Sources could not be refreshed. Try again.
      </p>
      <UAlert
        v-if="data.status === 'unavailable'"
        color="error"
        role="alert"
        title="Warehouse unavailable"
      >
        <template #actions>
          <UButton variant="outline" :loading="pending" @click="refresh">
            Try again
          </UButton>
        </template>
      </UAlert>
      <div v-else-if="!tables(data).length" class="space-y-2">
        <p role="status" class="text-sm text-ink/65">
          No tables are ready for this source yet. Check the source sync in
          Graphed or choose another source.
        </p>
        <UButton variant="outline" :loading="pending" @click="refresh">
          Check for tables
        </UButton>
      </div>
      <label v-else class="grid gap-1.5 text-sm font-medium">
        Table
        <select
          v-model="table"
          aria-label="Table"
          class="min-h-10 min-w-0 rounded-[10px] border border-ink/15 bg-paper px-2.5 focus-visible:outline-2 focus-visible:outline-ember"
        >
          <option :value="undefined" disabled>Choose a table</option>
          <option v-for="item in tables(data)" :key="item" :value="item">
            {{ item }}
          </option>
        </select>
      </label>
    </template>
  </Query>
</template>
