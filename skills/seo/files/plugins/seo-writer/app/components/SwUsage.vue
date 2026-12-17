<script setup lang="ts">
import { useSwQuery } from "../composables/useSwQuery";
import { articleLink } from "../utils/sw-data";

const props = defineProps<{ projectId: string }>();
const usage = useSwQuery("usage", () => ({ projectId: props.projectId }));
</script>

<template>
  <div class="space-y-4">
    <Query :query="usage" :is-empty="(data) => !data.tools.length">
      <template #loading>
        <div class="grid gap-3 sm:grid-cols-3">
          <SkeletonStat v-for="tile in 3" :key="tile" />
        </div>
        <GFrame
          v-for="table in 3"
          :key="table"
          inner-class="space-y-3 p-4 sm:p-5"
        >
          <Skeleton decorative class="h-7 w-32" />
          <SkeletonTable :columns="4" />
        </GFrame>
      </template>
      <template #empty>
        <GEmptyState
          title="No usage in the last 30 days"
          description="Usage will appear here after you run writer tools."
        >
          <UButton :to="articleLink('queue', projectId)">Open queue</UButton>
        </GEmptyState>
      </template>
      <template #default="{ data }">
        <div class="grid gap-3 sm:grid-cols-3">
          <KpiTile label="AI calls" :value="data.llmCalls" />
          <KpiTile label="Billed credits" :value="data.knownBilledCredits" />
          <KpiTile label="Unpriced calls" :value="data.unpricedCalls" />
        </div>
        <GFrame
          v-for="group in [
            {
              title: 'Usage by tool',
              rows: data.tools.map((row) => ({ ...row, label: row.tool })),
            },
            {
              title: 'Usage by day',
              rows: data.daily.map((row) => ({ ...row, label: row.day })),
            },
            {
              title: 'Usage by run',
              rows: data.runs.map((row) => ({ ...row, label: row.runId })),
            },
          ]"
          :key="group.title"
          inner-class="space-y-3 p-4 sm:p-5"
        >
          <h2 class="text-lg font-semibold">{{ group.title }}</h2>
          <div v-if="group.rows.length" class="overflow-x-auto">
            <table class="w-full text-left text-sm">
              <thead class="border-b border-ink/10 text-muted">
                <tr>
                  <th class="py-2">Name</th>
                  <th class="px-2 py-2 text-right">Tool calls</th>
                  <th class="px-2 py-2 text-right">AI calls</th>
                  <th class="py-2 text-right">Billed credits</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-ink/10">
                <tr v-for="row in group.rows" :key="row.label">
                  <td class="py-3 font-medium wrap-anywhere">
                    {{ row.label }}
                  </td>
                  <td class="px-2 py-3 text-right tabular-nums">
                    {{ row.calls }}
                  </td>
                  <td class="px-2 py-3 text-right tabular-nums">
                    {{ row.llmCalls }}
                  </td>
                  <td class="py-3 text-right tabular-nums">
                    {{ row.billedCredits ?? "—" }}
                    <span v-if="row.estimatedCalls"> (includes estimates)</span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <p v-else class="text-sm text-muted">No activity in this period.</p>
        </GFrame>
      </template>
    </Query>
  </div>
</template>
