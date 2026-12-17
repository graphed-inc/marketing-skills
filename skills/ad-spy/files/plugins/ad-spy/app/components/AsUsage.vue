<script setup lang="ts">
import type { AsUsageState } from "../composables/useAsUsage";
import { credits, shortDate } from "../utils/as-display";

const { state } = defineProps<{ state: AsUsageState }>();
const { runId, offset, limit, usage, recent } = state;
</script>

<template>
  <div class="space-y-4">
    <GFrame inner-class="space-y-4 p-4 sm:p-5">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h2 class="text-lg font-semibold">Recent Runs</h2>
        <UButton v-if="runId" variant="outline" @click="runId = ''">
          Show last 30 days
        </UButton>
      </div>
      <Query :query="recent">
        <template #loading>
          <ul
            role="status"
            aria-busy="true"
            aria-label="Loading recent Runs"
            class="divide-y divide-ink/10"
          >
            <li
              v-for="row in limit"
              :key="row"
              class="flex items-center justify-between gap-2 py-3"
            >
              <div class="space-y-1">
                <Skeleton decorative class="h-5 w-24" />
                <Skeleton decorative class="h-4 w-40 max-w-full" />
              </div>
              <div class="flex items-center gap-2">
                <Skeleton decorative class="h-5 w-14 rounded-full" />
                <Skeleton decorative class="h-7 w-20" />
              </div>
            </li>
          </ul>
        </template>
        <template #error="{ retry }">
          <AsQueryError title="Couldn’t load Runs" @retry="retry()" />
        </template>
        <template #default="{ data }">
          <ul v-if="data.runs.length" class="divide-y divide-ink/10">
            <li
              v-for="run in data.runs"
              :key="run.id"
              class="flex flex-wrap items-center justify-between gap-2 py-3"
            >
              <div class="min-w-0">
                <p class="font-medium capitalize">
                  {{ run.kind.replaceAll("-", " ") }}
                </p>
                <p class="break-all text-xs text-muted">
                  {{ shortDate(run.startedAt) }} · {{ run.id }}
                </p>
                <p v-if="run.error" class="text-sm text-error">
                  {{ run.error }}
                </p>
              </div>
              <div class="flex flex-wrap items-center gap-2">
                <GPill
                  :tone="run.status === 'completed' ? 'success' : 'neutral'"
                >
                  {{ run.status }}
                </GPill>
                <UButton
                  variant="outline"
                  size="sm"
                  :aria-pressed="runId === run.id"
                  @click="runId = run.id"
                >
                  View usage
                </UButton>
              </div>
            </li>
          </ul>
          <GEmptyState
            v-else-if="offset"
            title="No Runs on this page"
            description="Go back to the previous page to see more Runs."
          />
          <GEmptyState
            v-else
            title="No Runs recorded yet"
            description="Pull ads to start tracking usage by Run."
          >
            <UButton to="/ads/competitors" variant="outline">
              Open Competitors
            </UButton>
          </GEmptyState>
          <div
            v-if="offset || data.nextOffset !== null"
            class="flex justify-end gap-2"
          >
            <UButton
              variant="outline"
              :disabled="offset === 0"
              @click="offset = Math.max(0, offset - limit)"
            >
              Previous
            </UButton>
            <UButton
              variant="outline"
              :disabled="data.nextOffset === null"
              @click="offset = data.nextOffset ?? offset"
            >
              Next
            </UButton>
          </div>
        </template>
      </Query>
    </GFrame>
    <GFrame inner-class="space-y-4 p-4 sm:p-5">
      <h2 class="break-all text-lg font-semibold">
        {{ runId ? `Usage for ${runId}` : "Usage over the last 30 days" }}
      </h2>
      <Query :query="usage">
        <template #loading>
          <div
            role="status"
            aria-busy="true"
            aria-label="Loading usage metrics"
            class="grid gap-3 sm:grid-cols-3"
          >
            <div
              v-for="tile in 3"
              :key="tile"
              class="space-y-1 rounded-lg bg-ink/5 p-3"
            >
              <Skeleton decorative class="h-4 w-28" />
              <Skeleton decorative class="h-7 w-16" />
            </div>
          </div>
          <SkeletonTable
            :columns="3"
            :rows="3"
            :widths="['60%', '45%', '45%']"
            label="Loading tool usage"
          />
        </template>
        <template #error="{ retry }">
          <AsQueryError title="Couldn’t load usage" @retry="retry()" />
        </template>
        <template #default="{ data }">
          <dl class="grid gap-3 sm:grid-cols-3">
            <div class="rounded-lg bg-ink/5 p-3">
              <dt class="text-sm text-muted">Billed credits</dt>
              <dd class="text-xl font-semibold">
                {{ credits(data.credits) }}
              </dd>
            </div>
            <div class="rounded-lg bg-ink/5 p-3">
              <dt class="text-sm text-muted">AI calls</dt>
              <dd class="text-xl font-semibold">{{ data.llmCalls }}</dd>
            </div>
            <div class="rounded-lg bg-ink/5 p-3">
              <dt class="text-sm text-muted">Credits remaining today</dt>
              <dd class="text-xl font-semibold">
                {{ credits(data.remainingToday) }} /
                {{ data.dailyCreditLimit }}
              </dd>
            </div>
          </dl>
          <table
            v-if="data.byTool.length"
            class="w-full table-fixed text-left text-sm"
          >
            <thead class="border-b border-ink/10 text-muted">
              <tr>
                <th scope="col" class="w-3/5 py-2">Tool</th>
                <th scope="col" class="text-right">Calls</th>
                <th scope="col" class="text-right">Credits</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-ink/10">
              <tr v-for="row in data.byTool" :key="row.tool">
                <th scope="row" class="break-all py-2 pr-2 font-medium">
                  {{ row.tool }}
                </th>
                <td class="text-right tabular-nums">{{ row.calls }}</td>
                <td class="text-right tabular-nums">
                  {{ credits(row.credits)
                  }}<span v-if="row.estimatedCalls"> (includes estimates)</span>
                </td>
              </tr>
            </tbody>
          </table>
          <p v-else class="text-sm text-muted">
            {{
              runId
                ? "No tool calls recorded for this Run. Select another Run or show the last 30 days."
                : "No tool calls recorded in the last 30 days. Pull ads or run research to see usage here."
            }}
          </p>
        </template>
      </Query>
    </GFrame>
  </div>
</template>
