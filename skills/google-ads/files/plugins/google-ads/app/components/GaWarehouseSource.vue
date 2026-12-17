<script setup lang="ts">
import type { GaResult } from "../composables/useGaQuery";

const props = defineProps<{ label: string; keepSelection?: boolean }>();
const schema = defineModel<string>({ required: true });
const sources = useGaQuery("sources");
const connect = "https://graphed.com/warehouse/create";

function choices(data: GaResult<"sources">) {
  if (
    !props.keepSelection ||
    !schema.value ||
    data.some((source) => source.schema === schema.value)
  )
    return data;
  return [{ schema: schema.value, ready: false, missing: [] }, ...data];
}
</script>

<template>
  <Query :query="sources" :is-empty="() => false">
    <template #loading>
      <div class="space-y-1">
        <p class="text-sm">{{ label }}</p>
        <Skeleton class="h-9 w-full" label="Loading warehouse sources" />
      </div>
    </template>
    <template #default="{ data, refreshing }">
      <div class="space-y-2" :aria-busy="refreshing">
        <label v-if="data.length || keepSelection" class="grid gap-1 text-sm">
          {{ label }}
          <select
            v-model="schema"
            class="rounded-md border border-ink/15 bg-default p-2"
          >
            <option value="">Choose a warehouse source</option>
            <option
              v-for="source in choices(data)"
              :key="source.schema"
              :value="source.schema"
              :disabled="
                !source.ready && !(keepSelection && source.schema === schema)
              "
            >
              {{ source.schema
              }}{{
                source.ready
                  ? ""
                  : source.missing.length
                    ? " (syncing)"
                    : " (unavailable)"
              }}
            </option>
          </select>
        </label>
        <div v-if="!data.length" class="space-y-2">
          <p class="text-sm text-muted">
            No Google Ads warehouse sources found. If you just connected one,
            wait for its first sync.
          </p>
          <UButton :to="connect" variant="outline" size="sm">
            Connect a warehouse source
          </UButton>
        </div>
        <template v-else>
          <p v-if="!data.some(({ ready }) => ready)" class="text-sm text-muted">
            Wait for the connected source to finish syncing the required tables.
          </p>
          <p
            v-for="source in data.filter(({ ready }) => !ready)"
            :key="source.schema"
            class="break-words text-sm text-muted"
          >
            {{ source.schema }} is missing {{ source.missing.join(", ") }}.
          </p>
        </template>
        <UButton
          v-if="!data.some(({ ready }) => ready)"
          type="button"
          variant="ghost"
          size="sm"
          @click="sources.refetch().catch(() => undefined)"
        >
          Refresh sources
        </UButton>
      </div>
    </template>
  </Query>
</template>
