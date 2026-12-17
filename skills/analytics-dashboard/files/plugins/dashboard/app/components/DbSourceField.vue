<script setup lang="ts">
import { ref } from "vue";
import type { DbResult } from "../composables/useDbQuery";
import { useDbSourceRefresh } from "../composables/useDbRefresh";

const schema = defineModel<string>();
const sources = useDbQuery("sources");
const { refresh, pending, refreshFailed } = useDbSourceRefresh(sources, () => ({
  kind: "sources",
}));
const showOthers = ref(false);
const connect = "https://graphed.com/warehouse/create";

function selectable(data: DbResult<"sources">) {
  return data.sources.filter(
    (source) =>
      source.matchesDomain ||
      showOthers.value ||
      source.schema === schema.value,
  );
}
</script>

<template>
  <Query :query="sources">
    <template #loading>
      <div class="grid gap-1.5 text-sm font-medium">
        Source
        <Skeleton class="h-10 w-full rounded-[10px]" label="Loading sources" />
      </div>
    </template>
    <template #default="{ data, refreshing }">
      <div class="space-y-2" :aria-busy="refreshing || pending">
        <UButton
          variant="outline"
          color="neutral"
          :loading="pending"
          @click="refresh"
        >
          Refresh sources
        </UButton>
        <p v-if="refreshFailed" role="alert" class="text-sm text-ink/65">
          Sources could not be refreshed. Try again.
        </p>
        <UAlert
          v-if="data.status === 'unavailable'"
          color="error"
          role="alert"
          title="Warehouse unavailable"
          description="Check your warehouse connections in Graphed and try again."
        />
        <template v-else>
          <GEmptyState
            v-if="!selectable(data).length"
            :title="
              data.domain
                ? `No analytics connected for ${data.domain} yet`
                : data.sources.length
                  ? 'No site domain configured'
                  : 'No queryable sources yet'
            "
            :description="
              data.domain
                ? 'No synced source could be verified for this site. Connect Google Analytics or Search Console in Graphed, then check again after the first sync.'
                : data.sources.length
                  ? 'Set the dashboard domain in your App configuration or choose a source manually.'
                  : 'Connect a warehouse source in Graphed, then check again after the first sync.'
            "
          >
            <div
              v-if="data.domain || !data.sources.length"
              class="flex flex-wrap justify-center gap-2"
            >
              <UButton :to="connect" external variant="outline">
                Connect a source
              </UButton>
            </div>
          </GEmptyState>
          <label v-else class="grid gap-1.5 text-sm font-medium">
            Source
            <select
              v-model="schema"
              aria-label="Source"
              class="min-h-10 w-full min-w-0 rounded-[10px] border border-ink/15 bg-paper px-2.5 focus-visible:outline-2 focus-visible:outline-ember"
            >
              <option :value="undefined" disabled>Choose a source</option>
              <option
                v-for="source in selectable(data)"
                :key="source.schema"
                :value="source.schema"
              >
                {{ source.schema
                }}{{
                  !source.matchesDomain && !showOthers
                    ? " (current selection)"
                    : ""
                }}
              </option>
            </select>
          </label>
          <UButton
            v-if="
              data.sources.some(
                (source) => !source.matchesDomain && source.schema !== schema,
              )
            "
            color="neutral"
            variant="ghost"
            :aria-expanded="showOthers"
            @click="showOthers = !showOthers"
          >
            {{ showOthers ? "Hide other sources" : "Show other sources" }}
          </UButton>
        </template>
      </div>
    </template>
  </Query>
</template>
