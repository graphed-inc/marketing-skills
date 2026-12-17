<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useQueryState, useRoute } from "#imports";
import { addPromptsInput, defaultEngines, engine } from "../../inputs";
import { useAisQuery, type AisResult } from "../composables/useAisQuery";
import { availableEngines } from "../../engines-shared";
import { useAisRun } from "../composables/useAisRun";
import { engineNames, lines } from "../utils/ais-data";

type Row = AisResult<"prompts">["rows"][number];
const route = useRoute();
const runs = useAisRun();
const size = 25;
const offset = ref(0);
const editing = ref(false);
const newPrompts = ref("");
const addError = ref("");
const selection = ref<{ id: string; text: string }>();
const remove = ref(false);
const drawer = computed({
  get: () => Boolean(selection.value),
  set: (open: boolean) => {
    if (!open) {
      selection.value = undefined;
      remove.value = false;
    }
  },
});
const report = useAisQuery("prompts", () => ({
  limit: size,
  offset: offset.value,
}));
const project = useAisQuery("project");
const reportState = useQueryState(report);
const projectState = useQueryState(project);
const skeletonEngines = computed(
  () =>
    availableEngines(
      projectState.value.state === "success"
        ? projectState.value.data.engines
        : defaultEngines,
    ).length,
);
const selected = computed(() =>
  reportState.value.state === "success"
    ? reportState.value.data.rows.find(({ id }) => id === selection.value?.id)
    : undefined,
);
const selectedEngine = computed(() => {
  const value = engine.safeParse(route.query.engine);
  return value.success ? value.data : undefined;
});
const fromLink = ref(false);
watch(
  () => route.query.prompt,
  (id) => {
    if (typeof id !== "string") return;
    selection.value = {
      id,
      text:
        typeof route.query.text === "string"
          ? route.query.text
          : "Prompt answers",
    };
    fromLink.value = true;
  },
  { immediate: true },
);
function open(row: Row) {
  fromLink.value = false;
  selection.value = { id: row.id, text: row.text };
}
function status(cell: Row["cells"][number]) {
  if (!cell.runId) return "Unchecked";
  if (cell.status === "named")
    return cell.position ? `#${cell.position}` : "Named";
  return cell.status === "not-named" ? "Not named" : "No answer";
}
const invalidates = ["prompts", "estimate"];
async function add() {
  addError.value = "";
  const input = addPromptsInput.safeParse({
    prompts: lines(newPrompts.value).map((text) => ({ text })),
  });
  if (!input.success) {
    addError.value =
      input.error.issues[0]?.message ?? "Enter one prompt per line.";
    return;
  }
  if (await runs.run("add-prompts", input.data, invalidates)) {
    editing.value = false;
    newPrompts.value = "";
  }
}
async function pause(row: Row) {
  await runs.run(
    "pause-prompt",
    { promptId: row.id, active: !row.active },
    invalidates,
  );
}
async function removePrompt(row: Row) {
  if (await runs.run("remove-prompts", { promptIds: [row.id] }, invalidates)) {
    drawer.value = false;
  }
}
</script>

<template>
  <div class="min-w-0 space-y-4">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <p class="text-sm text-muted">
        Latest answer per engine. A number shows the order of your brand’s first
        mention.
        <span class="block lg:hidden">Scroll across to compare engines.</span>
      </p>
      <UButton @click="editing = true">Add prompts</UButton>
    </div>
    <UModal
      v-model:open="editing"
      title="Add prompts"
      description="Enter one buyer question per line."
    >
      <template #body>
        <UFormField label="New prompts" :error="addError || runs.state.error">
          <UTextarea v-model="newPrompts" :rows="5" class="w-full" />
        </UFormField>
      </template>
      <template #footer>
        <UButton variant="outline" @click="editing = false">Cancel</UButton>
        <UButton :loading="runs.state.busy" @click="add">Save prompts</UButton>
      </template>
    </UModal>
    <Query :query="report">
      <template #loading>
        <GFrame inner-class="min-w-0 overflow-hidden">
          <SkeletonTable
            class="lg:hidden"
            :columns="1 + skeletonEngines"
            label="Loading prompts"
          />
          <SkeletonTable
            class="hidden lg:block"
            :columns="4 + skeletonEngines"
            label="Loading prompts"
          />
        </GFrame>
      </template>
      <template #default="{ data, refreshing }">
        <GFrame inner-class="min-w-0 overflow-hidden">
          <div
            class="overflow-x-auto"
            role="region"
            aria-label="Prompt results by engine"
            tabindex="0"
          >
            <table class="w-full text-left text-sm">
              <thead class="border-b border-ink/10 bg-ink/[0.025] text-muted">
                <tr>
                  <th
                    scope="col"
                    class="sticky left-0 z-10 w-40 min-w-40 bg-paper px-3 py-3 font-medium lg:static lg:w-auto lg:min-w-56 lg:bg-transparent lg:px-4"
                  >
                    Prompt
                  </th>
                  <th
                    scope="col"
                    class="hidden px-3 py-3 text-right font-medium lg:table-cell"
                  >
                    Volume
                  </th>
                  <th
                    scope="col"
                    class="hidden min-w-28 px-3 py-3 font-medium lg:table-cell"
                  >
                    Topic
                  </th>
                  <th
                    scope="col"
                    class="hidden px-3 py-3 font-medium lg:table-cell"
                  >
                    Funnel
                  </th>
                  <th
                    v-for="key in data.engines"
                    :key="key"
                    scope="col"
                    class="min-w-21 px-2 py-3 text-center text-xs font-medium"
                  >
                    {{ engineNames[key] }}
                  </th>
                </tr>
              </thead>
              <tbody class="divide-y divide-ink/10">
                <tr
                  v-for="row in data.rows"
                  :key="row.id"
                  class="hover:bg-ink/[0.025]"
                  @click="open(row)"
                >
                  <th
                    scope="row"
                    class="sticky left-0 bg-paper px-3 py-3 align-top font-medium lg:static lg:bg-transparent lg:px-4 lg:align-middle"
                  >
                    <button
                      type="button"
                      class="text-left text-ember-ink hover:underline"
                      @click.stop="open(row)"
                    >
                      {{ row.text }}
                    </button>
                    <span
                      class="mt-1 block text-xs font-normal text-muted lg:hidden"
                    >
                      {{
                        [
                          row.topic,
                          row.funnel,
                          row.volume === null
                            ? ""
                            : `${row.volume.toLocaleString()} volume`,
                        ]
                          .filter(Boolean)
                          .join(" · ")
                      }}
                    </span>
                    <span v-if="!row.active" class="block text-xs text-muted"
                      >Paused</span
                    >
                  </th>
                  <td
                    class="hidden px-3 py-3 text-right tabular-nums lg:table-cell"
                  >
                    {{ row.volume?.toLocaleString() ?? "—" }}
                  </td>
                  <td class="hidden px-3 py-3 lg:table-cell">
                    {{ row.topic || "—" }}
                  </td>
                  <td class="hidden px-3 py-3 capitalize lg:table-cell">
                    {{ row.funnel }}
                  </td>
                  <td
                    v-for="key in data.engines"
                    :key="key"
                    class="px-2 py-3 text-center"
                  >
                    <template
                      v-for="cell in row.cells.filter(
                        ({ engine: value }) => value === key,
                      )"
                      :key="cell.engine"
                    >
                      <span
                        class="inline-block rounded-md px-1.5 py-1 text-xs"
                        :class="
                          cell.status === 'named'
                            ? 'bg-ember/12 font-semibold text-ember-ink'
                            : cell.status === 'not-named'
                              ? 'bg-ink/6 text-ink/75'
                              : 'text-muted'
                        "
                        :aria-label="
                          cell.status === 'named'
                            ? `Named, position ${cell.position}`
                            : undefined
                        "
                        >{{ status(cell) }}</span
                      >
                    </template>
                    <span
                      v-if="
                        !row.cells.some(({ engine: value }) => value === key)
                      "
                      class="text-xs text-muted"
                      >Unchecked</span
                    >
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <GEmptyState
            v-if="!data.rows.length"
            title="No tracked prompts on this page"
            :description="
              offset
                ? 'Return to the previous page to see tracked prompts.'
                : 'Add a buyer question to start tracking its answers.'
            "
          />
        </GFrame>
        <div
          v-if="offset || data.rows.length === size"
          class="flex flex-wrap items-center gap-3"
        >
          <UButton
            variant="outline"
            :disabled="offset === 0 || refreshing"
            @click="offset -= size"
          >
            Previous
          </UButton>
          <span class="text-sm text-muted">Page {{ 1 + offset / size }}</span>
          <UButton
            variant="outline"
            :disabled="data.rows.length !== size || refreshing"
            @click="offset += size"
          >
            Next
          </UButton>
        </div>
      </template>
    </Query>
    <USlideover
      v-model:open="drawer"
      :title="selection?.text ?? 'Prompt answers'"
      description="Engine answers, tracked mentions and cited sources."
      :ui="{ content: 'max-w-2xl' }"
    >
      <template #body>
        <template v-if="selection">
          <div v-if="selected" class="mb-4 flex flex-wrap gap-2">
            <UButton
              variant="outline"
              :loading="runs.state.busy"
              @click="pause(selected)"
            >
              {{ selected.active ? "Pause prompt" : "Resume prompt" }}
            </UButton>
            <UButton
              v-if="!remove"
              color="error"
              variant="outline"
              :disabled="runs.state.busy"
              @click="remove = true"
            >
              Remove prompt
            </UButton>
            <template v-else>
              <UButton
                color="error"
                :loading="runs.state.busy"
                @click="removePrompt(selected)"
              >
                Yes, remove
              </UButton>
              <UButton variant="ghost" @click="remove = false">
                Keep prompt
              </UButton>
            </template>
          </div>
          <UAlert
            v-if="runs.state.error"
            color="error"
            :title="runs.state.error"
            class="mb-4"
          />
          <Query :query="project">
            <template #loading>
              <GFrame inner-class="space-y-3 p-4">
                <SkeletonText :lines="4" label="Loading answer context" />
              </GFrame>
            </template>
            <template #default="{ data }">
              <AisAnswers
                :key="selection.id"
                :prompt-id="selection.id"
                :project="data"
                :run-id="
                  fromLink && typeof route.query.run === 'string'
                    ? route.query.run
                    : undefined
                "
                :engine="fromLink ? selectedEngine : undefined"
              />
            </template>
          </Query>
        </template>
      </template>
    </USlideover>
  </div>
</template>
