<script setup lang="ts">
import { computed, ref } from "vue";
import { navigateTo, useQueryState } from "#imports";
import type { AsGapsState } from "../composables/useAsGaps";
import type { AsResult } from "../composables/useAsQuery";
import { useAsRun } from "../composables/useAsRun";
import { estimateText, gapLevel, percent } from "../utils/as-display";

const { state } = defineProps<{ state: AsGapsState }>();
const runs = useAsRun();
const { requestedRun, rebuildNeeds, report, estimate, selected, evidence } = state;
const reportState = useQueryState(report);
const estimateState = useQueryState(estimate);
type Cell = NonNullable<AsResult<"gap-matrix">>["cells"][number];
const cells = computed(() => {
  const rows = new Map<string, Cell>();
  const state = reportState.value;
  if (state.state === "success")
    for (const cell of state.data.cells)
      rows.set(`${cell.persona}:${cell.need}`, cell);
  return rows;
});
const confirmResearch = ref(false);
const shades = {
  none: "bg-ink/5 text-ink",
  low: "bg-warning/10 text-warning",
  medium: "bg-success/10 text-success",
  high: "bg-success text-inverted",
};
const cost = computed(() => {
  const state = estimateState.value;
  return state.state === "success" && !state.refreshing
    ? estimateText(state.data.research)
    : "";
});

function reviewResearch() {
  if (rebuildNeeds.value) rebuildNeeds.value = false;
  else void estimate.refetch().catch(() => undefined);
  confirmResearch.value = true;
}

async function research() {
  if (!cost.value || runs.state.busy) return;
  confirmResearch.value = false;
  const completed = await runs.run(
    "research",
    { confirmed: true, exa: false, rebuildNeeds: rebuildNeeds.value },
    ["gap-matrix", "cell", "estimate", "setup"],
  );
  if (!completed) await estimate.refetch().catch(() => undefined);
  if (completed && requestedRun.value)
    await navigateTo("/ads/gaps", { replace: true });
}
</script>

<template>
  <div class="space-y-4">
    <GFrame inner-class="min-w-0 space-y-4 p-4 sm:p-5">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h2 class="text-lg font-semibold">Persona × need</h2>
        <Query :query="estimate">
          <template #loading
            >
<Skeleton label="Loading research estimate" class="h-8 w-28"
          />
</template>
          <template #error="{ retry }">
            <AsQueryError
              title="Couldn’t load the research estimate"
              @retry="retry()"
            />
          </template>
          <template #default="{ refreshing }">
            <UButton
              variant="outline"
              :disabled="runs.state.busy || refreshing"
              @click="reviewResearch"
            >
              Run research
            </UButton>
          </template>
        </Query>
      </div>
      <Query :query="report">
        <template #loading>
          <div
            role="status"
            aria-busy="true"
            aria-label="Loading research matrix"
            class="space-y-4"
          >
            <Skeleton decorative class="h-5 w-56" />
            <div class="max-w-full overflow-hidden">
              <div
                class="grid min-w-[52rem] grid-cols-[7rem_repeat(6,minmax(0,1fr))] gap-1.5 sm:grid-cols-[9rem_repeat(6,minmax(0,1fr))]"
              >
                <Skeleton
                  v-for="column in 7"
                  :key="column"
                  decorative
                  class="h-9"
                />
                <Skeleton
                  v-for="cell in 21"
                  :key="`cell-${cell}`"
                  decorative
                  class="h-24"
                />
              </div>
            </div>
            <Skeleton decorative class="h-5 w-64 max-w-full" />
          </div>
        </template>
        <template #error="{ retry }">
          <AsQueryError title="Couldn’t load research" @retry="retry()" />
        </template>
        <template #empty>
          <GEmptyState
            :title="
              requestedRun ? 'Research Run unavailable' : 'No research yet'
            "
            :description="
              requestedRun
                ? 'Open the latest research to find available evidence.'
                : 'Select Run research to compare customer quotes with the ads in your library.'
            "
          >
            <UButton v-if="requestedRun" to="/ads/gaps" variant="outline"
              >
See latest research
</UButton
            >
          </GEmptyState>
        </template>
        <template #default="{ data: matrix }">
          <p class="text-sm text-muted">
            {{ matrix.voices }} buyer voices · {{ matrix.adsMapped }} of
            {{ matrix.adsSampled }} ads mapped
          </p>
          <p class="text-xs text-muted lg:hidden">
            Scroll sideways to see all needs.
          </p>
          <div
            class="max-w-full overflow-x-auto"
            tabindex="0"
            role="region"
            aria-label="Persona by need scores, scroll for all needs"
          >
            <table
              class="w-full min-w-[52rem] table-fixed border-separate border-spacing-1.5 text-left text-sm"
            >
              <thead>
                <tr>
                  <th
                    scope="col"
                    class="sticky left-0 z-10 w-28 bg-paper p-2 text-muted sm:w-36"
                  >
                    Persona
                  </th>
                  <th
                    v-for="([kind, need], index) in matrix.needs"
                    :key="index"
                    scope="col"
                    class="px-2 pb-2 align-bottom"
                  >
                    <span
                      class="block text-xs font-normal capitalize text-muted"
                      >{{ kind }}</span
                    >{{ need }}
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(persona, index) in matrix.personas" :key="index">
                  <th scope="row" class="sticky left-0 z-10 bg-paper p-2">
                    {{ persona }}
                  </th>
                  <td v-for="([, need], column) in matrix.needs" :key="column">
                    <template
                      v-for="cell in [cells.get(`${index}:${column}`)]"
                      :key="cell?.need ?? column"
                    >
                      <template v-if="cell">
                        <button
                          type="button"
                          :aria-label="`${persona}, ${need}`"
                          class="block min-h-24 w-full rounded-lg p-2.5 text-left focus-visible:outline-offset-2"
                          :class="shades[gapLevel(cell.score)]"
                          @click="
                            selected = {
                              runId: matrix.runId,
                              persona: index,
                              need: column,
                            }
                          "
                        >
                          <span
                            class="block text-lg font-semibold tabular-nums"
                            >{{ percent(cell.score) }}</span
                          >
                          <span class="block text-xs tabular-nums"
                            >Demand {{ percent(cell.demand) }}</span
                          >
                          <span class="block text-xs tabular-nums"
                            >Coverage {{ percent(cell.coverage) }}</span
                          >
                        </button>
                        <details
                          v-if="cell.mappedVoices.length"
                          class="mt-1 text-xs"
                        >
                          <summary class="cursor-pointer px-2 py-1 text-muted">
                            {{ cell.voices }} buyer voices
                          </summary>
                          <ul class="space-y-2 break-words px-2 pb-2">
                            <li
                              v-for="voice in cell.mappedVoices"
                              :key="voice.id"
                            >
                              <blockquote>{{ voice.text }}</blockquote>
                              <p v-if="voice.title" class="text-muted">
                                {{ voice.title }}
                              </p>
                            </li>
                          </ul>
                        </details>
                      </template>
                    </template>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <div
            class="flex flex-wrap items-center gap-2 text-xs"
            aria-label="Gap score legend"
          >
            <span class="font-semibold">Gap score</span>
            <span :class="shades.none" class="rounded-md px-2 py-1"
              >None · 0%</span
            >
            <span :class="shades.low" class="rounded-md px-2 py-1"
              >Low · &lt;20%</span
            >
            <span :class="shades.medium" class="rounded-md px-2 py-1"
              >Medium · 20–49%</span
            >
            <span :class="shades.high" class="rounded-md px-2 py-1"
              >High · 50%+</span
            >
          </div>
          <p class="text-sm text-muted">
            Score is demand × (1 − coverage). Select a cell to review the
            evidence.
          </p>
          <UAlert
            v-if="matrix.warnings.length"
            color="warning"
            :title="matrix.warnings.join(' · ')"
          />
        </template>
      </Query>
    </GFrame>
    <AsGapDetail
      v-if="selected"
      :key="`${selected.runId}:${selected.persona}:${selected.need}`"
      v-bind="selected"
      :query="evidence"
      @close="selected = undefined"
    />
    <AsConfirm
      v-if="confirmResearch"
      title="Run buyer research"
      :cost="cost"
      :busy="runs.state.busy"
      description="Sample customer language and map it against your competitor ads."
      @close="confirmResearch = false"
      @confirm="research"
    >
      <template #estimate>
        <AsQueryError
          v-if="estimateState.state === 'error'"
          title="Couldn’t load the research estimate"
          @retry="estimateState.retry()"
        />
        <p v-else-if="cost" class="font-semibold">{{ cost }}</p>
        <Skeleton
          v-else
          label="Loading research estimate"
          class="h-6 w-64 max-w-full"
        />
      </template>
      <UCheckbox v-model="rebuildNeeds" label="Rebuild needs" />
    </AsConfirm>
  </div>
</template>
