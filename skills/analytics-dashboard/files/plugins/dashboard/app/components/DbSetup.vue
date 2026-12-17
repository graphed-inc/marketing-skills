<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from "vue";
import { z } from "zod";
import { boardInput, identifier, title } from "../../inputs";
import { refreshProjection } from "../utils/refreshProjection";
import {
  draftBoard,
  initialSetup,
  setupState,
  setupResult,
  setupSteps,
  type Draft,
  type Setup,
} from "../../setup";

const router = useRouter();
const client = useGraphed();
const actions = useDbBoards();
const enabled = ref(true);
const estimate = ref<{ label: string; fingerprint: string }>();
const busy = ref(false);
const finishError = ref("");
const pick = ref(-1);
const setupQuery = useDbQuery("setup");
const initial = useQueryState(setupQuery);
let loaded = false;
const estimateSchema = z
  .object({
    label: z.string().nullable(),
    fingerprint: z.string().nullable(),
    asOf: z.iso.datetime().optional(),
    stale: z.boolean().optional(),
  })
  .nullable();
const suggestionsSchema = z.array(boardInput).max(3);

let estimateRequest = 0;
onUnmounted(() => { estimateRequest++; });

async function readEstimate(schema: string) {
  const request = ++estimateRequest;
  const read = async () =>
    estimateSchema.parse(
      await client.call("dashboard/queries/suggestion-estimate", { schema }),
    );
  const apply = (result: z.output<typeof estimateSchema>) => {
    if (request !== estimateRequest) return;
    estimate.value =
      result?.label && result.fingerprint
        ? { label: result.label, fingerprint: result.fingerprint }
        : undefined;
  };
  const first = await read();
  apply(first);
  if (!first?.stale) return;

  // Keep the stored estimate visible while the free metadata refresh runs.
  void refreshProjection(
    () => client.call("dashboard/actions/refresh-sources", {
      target: { kind: "estimate", schema },
      ...(first.asOf && { asOf: first.asOf }),
    }),
    async () => {
      const result = await read();
      apply(result);
      return result?.asOf;
    },
    () => request === estimateRequest,
  ).catch(() => undefined);
}

const wizard = useSetupWizard<Draft>({
  steps: [
    {
      id: "source",
      title: "Choose a source",
      description: "Select a connected warehouse schema.",
      schema: z.object({ schema: identifier }),
    },
    {
      id: "table",
      title: "Choose a table",
      description: "Select the table that contains your metric.",
      schema: z.object({ table: identifier }),
    },
    {
      id: "measure",
      title: "Choose a measure",
      description: "Choose the date and metric the board should track.",
      schema: z.object({
        dateColumn: identifier,
        metric: z.string(),
        groupBy: identifier.optional(),
        title,
      }),
    },
    {
      id: "preview",
      title: "Preview your board",
      description: "Check the metric against the default reporting window.",
    },
    {
      id: "suggest",
      title: "Suggest boards",
      description:
        "Get up to three ideas based on the tables and column types in this source.",
      estimate: () => estimate.value?.label ?? "Estimate unavailable",
      skip: true,
      when: () => enabled.value,
      async run(values, attempt) {
        if (!values.fingerprint)
          throw new Error("A confirmed estimate is required.");
        const handle = await client.start(
          "dashboard/actions/suggest-boards",
          {
            confirmed: true,
            attempt,
            fingerprint: values.fingerprint,
          },
          { idempotencyKey: attempt },
        );
        const result = z
          .union([
            z.object({ suggestions: suggestionsSchema, warning: z.string() }),
            suggestionsSchema.transform((suggestions) => ({
              suggestions,
              warning: "",
            })),
          ])
          .parse(await handle.result());
        return {
          suggestions: JSON.stringify(result.suggestions),
          suggestionWarning: result.warning,
        };
      },
    },
  ],
  async load() {
    const current = initial.value;
    if (current.state !== "success")
      throw new Error("Setup could not be loaded.");
    const state = loaded
      ? setupResult.parse(await client.call("dashboard/queries/setup", {}))
      : current.data;
    loaded = true;
    enabled.value = state.suggestionsEnabled;
    if (
      state.step === "suggest" &&
      !state.pending &&
      state.values.schema &&
      enabled.value
    ) {
      await readEstimate(state.values.schema);
    }
    if (state.step === "suggest" && !enabled.value) {
      return actions.saveSetup({
        step: null,
        values: { ...state.values, saveKey: crypto.randomUUID() },
      });
    }
    if (state.step === null) {
      if (state.values.boardId) {
        const list = z
          .array(z.object({ id: z.string() }))
          .parse(await client.call("dashboard/queries/boards", {}));
        if (list.some(({ id }) => id === state.values.boardId)) {
          await router.replace(`/dashboards/${state.values.boardId}`);
          return state;
        }
      }
      if (state.values.boardId || !draftBoard(state.values).success)
        return actions.saveSetup({
          ...initialSetup(state.values.defaultRange),
        });
    }
    return state;
  },
  async save(state) {
    const next: Setup = setupState.parse(state);
    const previous = wizard.state.value?.values;
    if (next.step === "table" && previous?.schema !== next.values.schema) {
      next.values = {
        schema: next.values.schema,
        defaultRange: next.values.defaultRange,
      };
    }
    if (next.step === "measure" && previous?.table !== next.values.table) {
      next.values = {
        schema: next.values.schema,
        table: next.values.table,
        defaultRange: next.values.defaultRange,
      };
    }
    if (next.step === "suggest" && next.values.schema && !next.pending) {
      await readEstimate(next.values.schema);
      next.values.fingerprint = estimate.value?.fingerprint;
    }
    if (next.pending) {
      if (!estimate.value)
        throw new Error(
          "The AI estimate is unavailable. Skip suggestions to continue.",
        );
      next.values.fingerprint = estimate.value.fingerprint;
    }
    if (next.step === null) next.values.saveKey ??= crypto.randomUUID();
    return actions.saveSetup({
      ...next,
      ...(next.pending ? { confirmed: true as const } : {}),
    });
  },
});

const { state, step, busy: wizardBusy } = wizard;
watch(
  initial,
  (current) => {
    if (loaded || current.state !== "success") return;
    const data = current.data;
    // Reconciliation can read an estimate, navigate, or resume a pending run.
    // The wizard performs those operations after mounting.
    if (
      data.pending ||
      data.step === "suggest" ||
      (data.step === null &&
        (data.values.boardId || !draftBoard(data.values).success))
    )
      return;
    enabled.value = data.suggestionsEnabled;
    state.value = data;
    loaded = true;
  },
  { immediate: true, flush: "sync" },
);

const config = computed(() =>
  state.value ? draftBoard(state.value.values) : undefined,
);
const suggestions = computed(() => {
  const text = state.value?.values.suggestions;
  return text ? suggestionsSchema.parse(JSON.parse(text)) : [];
});
const canGoBack = computed(() =>
  Boolean(step.value && step.value.id !== "source" && !state.value?.pending),
);
async function back() {
  const current = state.value;
  if (!current?.step || !canGoBack.value || wizardBusy.value || busy.value)
    return;
  const index = setupSteps.findIndex((step) => step === current.step);
  const previous = setupSteps[index - 1];
  if (!previous) return;
  busy.value = true;
  finishError.value = "";
  try {
    state.value = await actions.saveSetup({
      step: previous,
      values: current.values,
    });
  } catch (cause) {
    finishError.value =
      cause instanceof Error
        ? cause.message
        : "The previous step could not be loaded.";
  } finally {
    busy.value = false;
  }
}
async function finish() {
  const current = state.value;
  const proposal =
    pick.value < 0
      ? config.value?.success
        ? config.value.data
        : undefined
      : suggestions.value[pick.value];
  if (!current || !proposal || busy.value) return;
  busy.value = true;
  finishError.value = "";
  try {
    const saved = await actions.save(
      proposal,
      undefined,
      current.values.saveKey
        ? `${current.values.saveKey}:${pick.value}`
        : undefined,
    );
    await actions.saveSetup({
      step: null,
      values: { ...current.values, boardId: saved.id },
    });
    await router.push(`/dashboards/${saved.id}`);
  } catch (cause) {
    finishError.value =
      cause instanceof Error ? cause.message : "The board could not be saved.";
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="min-w-0 space-y-5">
    <GPageHeader
      title="Build your first board"
      description="Start with one warehouse table and a metric you want to follow."
    />
    <UAlert
      v-if="state?.values.suggestionWarning"
      color="warning"
      :title="state.values.suggestionWarning"
    />
    <UAlert
      v-if="finishError"
      role="alert"
      color="error"
      :title="finishError"
    />
    <Query :query="setupQuery">
      <template #loading>
        <GFrame inner-class="space-y-6 p-4 sm:p-7">
          <SkeletonText :lines="4" label="Loading setup" />
        </GFrame>
      </template>
      <template #default>
        <SetupWizard :wizard="wizard">
          <template #default="{ step: current, values }">
            <DbSourceField
              v-if="current.id === 'source'"
              v-model="values.schema"
            />
            <DbTableField
              v-else-if="current.id === 'table' && values.schema"
              v-model="values.table"
              :schema="values.schema"
            />
            <DbMeasureFields
              v-else-if="
                current.id === 'measure' && values.schema && values.table
              "
              :model-value="values"
              :schema="values.schema"
              :table="values.table"
            />
            <DbPreview
              v-else-if="current.id === 'preview' && config?.success"
              :config="config.data"
            />
            <p v-else-if="current.id === 'suggest'" class="text-sm text-ink/65">
              Suggestions are optional. You can save the board you just
              previewed.
            </p>
          </template>
          <template #complete>
            <section class="min-w-0 space-y-4">
              <h2 class="text-xl font-semibold">Finish your dashboard</h2>
              <div v-if="config?.success" class="grid gap-2">
                <label
                  v-for="(board, index) in [config.data, ...suggestions]"
                  :key="index"
                  class="flex cursor-pointer items-start gap-3 rounded-[10px] border border-ink/10 px-3 py-2"
                >
                  <input
                    v-model="pick"
                    type="radio"
                    name="board-choice"
                    :value="index - 1"
                    class="mt-1 accent-ember"
                  />
                  <span class="min-w-0 break-words">
                    <span class="block text-sm font-medium">{{
                      board.title
                    }}</span>
                    <span class="text-sm text-ink/55">{{
                      index === 0
                        ? "Your preview"
                        : `${board.table} · ${board.measure.kind === "sum" ? board.measure.column : "Row count"}`
                    }}</span>
                  </span>
                </label>
              </div>
              <UButton
                :disabled="!config?.success"
                :loading="busy"
                @click="finish"
              >
                Save board
              </UButton>
            </section>
          </template>
        </SetupWizard>
      </template>
    </Query>
    <UButton
      v-if="canGoBack"
      variant="ghost"
      color="neutral"
      :disabled="wizardBusy || busy"
      @click="back"
    >
      Back
    </UButton>
  </div>
</template>
