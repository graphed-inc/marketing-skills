<script setup lang="ts">
const usage = useGaQuery("usage");
const fmt = useFormat();
</script>
<template>
  <GFrame inner-class="space-y-4 p-4 sm:p-6">
    <h2 class="text-lg font-semibold">Tool calls</h2>
    <p class="text-sm text-muted">
      Warehouse reviews are free. AI judgment and keyword research use credits
      when confirmed.
    </p>
    <Query :query="usage">
      <template #loading>
        <GaListSkeleton label="Loading tool usage" />
      </template>
      <template #empty>
        <GEmptyState
          title="No paid tool calls yet"
          description="Confirmed AI reviews and keyword research will appear here."
        >
          <UButton to="/google-ads" variant="outline">Open overview</UButton>
        </GEmptyState>
      </template>
      <template #default="{ data, refreshing }">
        <ul :aria-busy="refreshing" class="divide-y divide-ink/10">
          <li
            v-for="row in data"
            :key="row.id"
            class="flex flex-wrap justify-between gap-2 py-3 text-sm"
          >
            <div>
              <p class="font-medium">
                {{
                  row.tool.startsWith("llm:")
                    ? "AI search-term judgment"
                    : "Keyword research"
                }}
              </p>
              <p class="text-muted">
                {{ row.createdAt.slice(0, 10) }} · {{ row.status }}
              </p>
            </div>
            <GPill>
              {{
                row.billedMicros === null
                  ? "Pending"
                  : fmt.number(row.billedMicros / 10000) + " credits"
              }}{{ row.estimated ? " (estimated)" : "" }}
            </GPill>
          </li>
        </ul>
      </template>
    </Query>
  </GFrame>
</template>
