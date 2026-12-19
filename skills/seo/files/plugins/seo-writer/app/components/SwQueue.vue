<script setup lang="ts">
import { ref } from "vue";
import type { z } from "zod";
import type { sourceSelection } from "../../inputs";
import {
  useSwQuery,
  type SwProject,
  type SwQueueItem,
} from "../composables/useSwQuery";
import { useSwRun } from "../composables/useSwRun";
import { articleLink } from "../utils/sw-data";
import {
  queueColumns,
  queueColumnLayout,
  queueRowLayout,
} from "../utils/sw-queue-layout";

const props = defineProps<{ project: SwProject }>();
const runs = useSwRun();
const offset = ref(0);
const queue = useSwQuery("queue", () => ({
  projectId: props.project.id,
  offset: offset.value,
}));
const paid = ref<{ action: "brief" | "draft" | "push"; row: SwQueueItem }>();
const selection =
  ref<Exclude<z.output<typeof sourceSelection>, { source: "manual" }>>();
const manual = ref("");
const showSources = ref(false);
const statuses = {
  queued: "Queued",
  briefed: "Briefed",
  drafted: "Drafted",
  pushed: "Pushed",
  failed: "Failed",
};
async function add(selection: z.output<typeof sourceSelection>) {
  return runs.run("add-queue", { projectId: props.project.id, selection }, [
    "queue",
  ]);
}
async function addManual() {
  const keyword = manual.value.trim();
  if (keyword && (await add({ source: "manual", keywords: [keyword] }))) {
    offset.value = 0;
    manual.value = "";
  }
}
async function addSelected() {
  if (selection.value && (await add(selection.value))) {
    offset.value = 0;
    selection.value = undefined;
  }
}
function changePriority(row: SwQueueItem, event: Event) {
  if (!(event.target instanceof HTMLInputElement)) return;
  const priority = event.target.valueAsNumber;
  if (priority === row.priority) return;
  if (event.target.checkValidity() && Number.isInteger(priority))
    void runs.run(
      "set-priority",
      { projectId: props.project.id, itemId: row.id, priority },
      ["queue"],
    );
  else event.target.value = String(row.priority);
}
</script>

<template>
  <div class="space-y-5">
    <GFrame inner-class="space-y-4 p-4 sm:p-5">
      <div
        class="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2 sm:flex sm:flex-wrap sm:justify-between sm:gap-3"
      >
        <form
          class="contents sm:flex sm:min-w-0 sm:flex-1 sm:flex-wrap sm:items-end sm:gap-2"
          @submit.prevent="addManual"
        >
          <label
            class="col-span-2 grid min-w-0 flex-1 gap-1 text-sm font-medium sm:min-w-40 sm:max-w-sm"
          >
            Manual keyword
            <input
              v-model="manual"
              type="text"
              maxlength="200"
              placeholder="e.g. best beans for cold brew"
              class="w-full rounded-lg border border-ink/15 bg-paper px-3 py-2"
            />
          </label>
          <UButton
            type="submit"
            class="justify-self-start"
            :disabled="!manual.trim() || runs.state.busy"
          >
            Add keyword
          </UButton>
        </form>
        <UButton
          variant="outline"
          :aria-expanded="showSources"
          @click="showSources = !showSources"
        >
          Import keywords
        </UButton>
      </div>
      <div v-if="showSources" class="max-w-xl space-y-3">
        <SwKeywordPicker
          v-model="selection"
          :project-id="project.id"
          :maximum="100"
        />
        <UButton :disabled="!selection || runs.state.busy" @click="addSelected">
          Add selected keywords
        </UButton>
      </div>
    </GFrame>
    <Query :query="queue">
      <template #loading><SwQueueSkeleton /></template>
      <template #default="{ data, refreshing }">
        <GFrame inner-class="p-0">
          <div
            role="table"
            aria-label="Keyword queue"
            :aria-busy="refreshing"
            class="divide-y divide-ink/10"
          >
            <div
              role="row"
              :class="queueColumnLayout"
              class="hidden gap-3 px-5 py-3 text-xs font-semibold tracking-wide text-muted uppercase lg:grid"
            >
              <span
                v-for="column in queueColumns"
                :key="column"
                role="columnheader"
              >
                {{ column }}
              </span>
            </div>
            <div
              v-for="row in data.items"
              :key="row.id"
              role="row"
              :class="[queueRowLayout, queueColumnLayout]"
            >
              <div role="cell" class="col-span-2 min-w-0 lg:col-span-1">
                <div class="font-semibold wrap-anywhere text-highlighted">
                  {{ row.keyword }}
                </div>
                <SwSearchEvidence
                  v-if="row.metrics.searchConsole"
                  :evidence="row.metrics.searchConsole"
                  class="mt-1"
                />
                <div v-if="row.lastError" class="mt-1 text-xs text-muted">
                  {{ row.lastError }}
                </div>
                <div
                  v-if="row.brief || row.draft"
                  class="mt-1 flex flex-wrap gap-3 text-xs"
                >
                  <NuxtLink
                    v-if="row.brief"
                    :to="articleLink('brief', project.id, row.id)"
                    class="text-ember-ink underline"
                  >
                    View brief
                  </NuxtLink>
                  <NuxtLink
                    v-if="row.draft"
                    :to="articleLink('draft', project.id, row.id)"
                    class="text-ember-ink underline"
                  >
                    View draft
                  </NuxtLink>
                </div>
              </div>
              <div role="cell" class="col-span-2 text-sm lg:col-span-1">
                <span class="font-medium tabular-nums">{{
                  row.metrics.volume?.toLocaleString("en-US") ?? "—"
                }}</span>
                <span class="text-muted">
                  volume · KD {{ row.metrics.kd ?? "—" }}</span
                >
                <div class="text-xs text-muted">
                  {{ row.metrics.intent ?? "Intent unavailable" }}
                </div>
              </div>
              <div role="cell" class="flex items-center gap-2">
                <span class="text-xs text-muted lg:hidden">Priority</span>
                <input
                  :key="row.priority"
                  type="number"
                  min="1"
                  max="1000"
                  required
                  :aria-label="`Priority for ${row.keyword}`"
                  :value="row.priority"
                  :disabled="runs.state.busy"
                  class="w-14 rounded-md border border-ink/15 bg-paper px-1.5 py-1 text-sm tabular-nums"
                  @change="changePriority(row, $event)"
                />
              </div>
              <div role="cell">
                <GPill
                  :tone="
                    row.activeRun || row.status === 'failed'
                      ? 'ember'
                      : row.status === 'pushed' || row.status === 'drafted'
                        ? 'success'
                        : 'neutral'
                  "
                >
                  {{ row.activeRun ? "Running" : statuses[row.status] }}
                </GPill>
              </div>
              <div
                role="cell"
                class="col-span-2 flex flex-wrap items-center gap-1.5 lg:col-span-1"
              >
                <UButton
                  size="sm"
                  variant="outline"
                  :disabled="Boolean(row.activeRun) || runs.state.busy"
                  @click="paid = { action: 'brief', row }"
                >
                  Brief
                </UButton>
                <UButton
                  size="sm"
                  variant="outline"
                  :disabled="
                    !row.brief || Boolean(row.activeRun) || runs.state.busy
                  "
                  @click="paid = { action: 'draft', row }"
                >
                  Draft
                </UButton>
                <UButton
                  size="sm"
                  variant="outline"
                  :disabled="
                    !row.draft ||
                    row.draft.briefId !== row.brief?.id ||
                    !!row.draft.remoteId ||
                    project.cms !== 'wordpress' ||
                    !project.cmsConnection ||
                    !!row.activeRun ||
                    runs.state.busy
                  "
                  @click="paid = { action: 'push', row }"
                >
                  Push
                </UButton>
              </div>
            </div>
            <GEmptyState
              v-if="!data.items.length"
              :title="
                offset ? 'No keywords on this page' : 'The queue is empty'
              "
              :description="
                offset
                  ? 'Go back to the previous page.'
                  : 'Add a keyword to write your first brief.'
              "
            />
          </div>
        </GFrame>
        <div v-if="offset || data.nextOffset" class="flex gap-2">
          <UButton
            variant="outline"
            :disabled="!offset"
            @click="offset = Math.max(0, offset - 50)"
          >
            Previous
          </UButton>
          <UButton
            variant="outline"
            :disabled="!data.nextOffset"
            @click="offset = data.nextOffset ?? offset"
          >
            Next
          </UButton>
        </div>
      </template>
    </Query>
    <SwConfirm
      v-if="paid"
      :action="paid.action"
      :project-id="project.id"
      :item-id="paid.row.id"
      :keyword="paid.row.keyword"
      :draft-id="paid.row.draft?.id"
      :ranking-page="paid.row.metrics.searchConsole?.page"
      @close="paid = undefined"
    />
  </div>
</template>
