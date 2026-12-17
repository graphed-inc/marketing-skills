<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { z } from "zod";
import { demoColumns } from "../../demo-shared";
import { jsonObject, type JsonObject } from "../../model-shared";
import { setupStep } from "../../setup-shared";
import type { EnQuote } from "../composables/useEnActions";

const rpc = useEnActions();
const { busy, error } = rpc;
const nuxt = useNuxtApp();
const library = useEnQuery("presets");
const sheetId = ref("");
const columnIds = ref<string[]>([]);
const title = ref("Demo prospects");
const sourceMode = ref<"lead" | "typed" | "csv">("lead");
const typed = ref<JsonObject[]>([]);
const newSheetId = ref("");
const lead = ref<{ quote: EnQuote; input: JsonObject }>();
const approvedQuote = ref<EnQuote>();
const resume = ref<{
  action: "start-lead-search" | "start-run";
  input: JsonObject;
  token: string;
}>();
const pendingSchema = z.object({
  action: z.enum(["start-lead-search", "start-run"]),
  input: jsonObject,
  token: z.string(),
});
const setupSchema = z.object({
  step: setupStep,
  sheetId: z.string(),
  columnIds: z.array(z.string()),
  pending: pendingSchema.nullable().optional(),
});
const idSchema = z.object({ id: z.string() });
const quoteInput = computed(() => ({
  kind: "column",
  sheetId: sheetId.value,
  columnIds: columnIds.value,
  mode: "empty",
}));
const addedSource = ref(false);
const skipped = ref(false);
let leadRevision = 0;

async function saveSetup(
  step: z.output<typeof setupStep>,
  pending?: z.output<typeof pendingSchema>,
) {
  const saved = setupSchema.parse(
    await rpc.action("save-setup", {
      step,
      ...(sheetId.value ? { sheetId: sheetId.value } : {}),
      columnIds: columnIds.value,
      pending: pending ?? null,
    }),
  );
  resume.value = saved.pending ?? undefined;
  return saved;
}

async function ensureSheet(kind = "people") {
  if (sheetId.value) return sheetId.value;
  if (!title.value.trim()) throw new Error("Enter a sheet name.");
  newSheetId.value ||= crypto.randomUUID();
  const result = idSchema.parse(
    await rpc.action(
      "create-sheet",
      { id: newSheetId.value, name: title.value, kind },
      newSheetId.value,
    ),
  );
  sheetId.value = result.id;
  await saveSetup("source");
  return result.id;
}

async function confirmed(
  action: "start-lead-search" | "start-run",
  input: JsonObject,
  token: string,
) {
  await saveSetup(action === "start-lead-search" ? "source" : "run", {
    action,
    input,
    token,
  });
  return rpc.action(action, { ...input, token, confirmed: true }, token);
}

async function populateColumns() {
  const source = z
    .object({ inputNames: z.array(z.string()) })
    .parse(await rpc.query("sheet", { sheetId: sheetId.value, page: 0 }));
  const ids: string[] = [];
  for (const [index, draft] of demoColumns(source.inputNames).entries()) {
    const id = `${sheetId.value}:demo:${index}`;
    const saved = idSchema.parse(
      await rpc.action(
        "add-column",
        { sheetId: sheetId.value, id, ...draft },
        id,
      ),
    );
    ids.push(saved.id);
  }
  columnIds.value = ids;
}

const wizard = useSetupWizard({
  steps: [
    {
      id: "source",
      title: "Choose a row source",
      description:
        "Start with a 10-person demo search, import a CSV, or type a few rows.",
    },
    {
      id: "columns",
      title: "Review suggested columns",
      description:
        "Find a work email, verify it, and draft a short first line.",
    },
    {
      id: "run",
      title: "Run your first enrichment",
      description:
        "Review the estimate for these rows. Auto-update starts off.",
    },
  ],
  async load() {
    const saved = setupSchema.parse(await rpc.query("setup"));
    sheetId.value = saved.sheetId;
    columnIds.value = saved.columnIds;
    resume.value = saved.pending ?? undefined;
    return { step: saved.step === "done" ? null : saved.step, values: {} };
  },
  async save(next) {
    const current = wizard.step.value?.id;
    if (current === "source") {
      if (!addedSource.value && sourceMode.value === "typed") {
        if (!typed.value.length) throw new Error("Add at least one row first.");
        const id = await ensureSheet();
        await rpc.action(
          "add-rows",
          { sheetId: id, rows: typed.value },
          `${id}:typed`,
        );
        addedSource.value = true;
      }
      if (!addedSource.value)
        throw new Error("Add rows from your selected source to continue.");
    } else if (current === "columns") {
      await populateColumns();
    } else if (current === "run" && !skipped.value) {
      const token = approvedQuote.value?.token;
      if (!token) throw new Error("Wait for the cost estimate.");
      await confirmed("start-run", quoteInput.value, token);
    }
    const saved = await saveSetup(
      next.step === null ? "done" : setupStep.parse(next.step),
    );
    if (saved.step === "done") {
      nuxt.$graphedQueries.removeQueries(["enrichment/queries/setup"]);
      nuxt.$graphedQueries.removeQueries(["enrichment/queries/sheets"]);
    }
    return { step: saved.step === "done" ? null : saved.step, values: {} };
  },
});

function clearLead() {
  leadRevision++;
  lead.value = undefined;
}

watch(sourceMode, clearLead);

function estimateLead(source: string, inputs: Record<string, string>) {
  return rpc.perform(async () => {
    clearLead();
    const revision = leadRevision;
    const id = await ensureSheet(
      source === "google_maps" ? "companies" : "people",
    );
    const input = { kind: "lead", sheetId: id, source, inputs };
    const quote = await rpc.estimate(input);
    if (revision === leadRevision) lead.value = { input, quote };
  });
}

async function runEnrichment(quote: EnQuote) {
  approvedQuote.value = quote;
  await wizard.advance(undefined, true);
  approvedQuote.value = undefined;
}
function runLead() {
  const request = lead.value;
  if (!request) return;
  return rpc.perform(async () => {
    await confirmed("start-lead-search", request.input, request.quote.token);
    addedSource.value = true;
    await wizard.advance();
  });
}
function importCsv(csv: string, mapping: Record<string, string>) {
  return rpc.perform(async () => {
    const id = await ensureSheet();
    await rpc.action("import-csv", { sheetId: id, csv, mapping }, `${id}:csv`);
    addedSource.value = true;
    await wizard.advance();
  });
}
function reconnect() {
  const request = resume.value;
  if (!request) return;
  return rpc.perform(async () => {
    await rpc.action(
      request.action,
      { ...request.input, token: request.token, confirmed: true },
      request.token,
    );
    if (request.action === "start-lead-search") addedSource.value = true;
    else skipped.value = true;
    await wizard.advance(undefined, true);
  });
}
function discardResume() {
  return rpc.perform(async () => {
    const step = wizard.step.value?.id;
    if (step) await saveSetup(setupStep.parse(step));
  });
}
</script>

<template>
  <div class="mx-auto min-w-0 max-w-3xl space-y-5">
    <GPageHeader
      title="Set up Enrichment"
      description="Build your first sheet and review the cost before running it."
    />
    <SetupWizard :wizard="wizard">
      <template #default="{ step }">
        <div
          v-if="resume"
          class="space-y-2 rounded-xl border border-ink/10 p-4"
        >
          <p>A confirmed run was saved.</p>
          <div class="flex gap-2">
            <UButton size="sm" :loading="busy" @click="reconnect">
              Reconnect to run
            </UButton>
            <UButton
              size="sm"
              color="neutral"
              variant="outline"
              :disabled="busy"
              @click="discardResume"
            >
              Return to review
            </UButton>
          </div>
        </div>
        <p v-if="error" role="alert" class="text-error">
          {{ error }}
        </p>
        <template v-if="step.id === 'source'">
          <label class="block space-y-1 text-sm">
            <span class="font-medium">Sheet name</span>
            <UInput
              v-model="title"
              class="w-full"
              maxlength="120"
              :disabled="Boolean(sheetId)"
            />
          </label>
          <div class="grid grid-cols-3 gap-2" aria-label="Row source">
            <button
              v-for="option in [
                { id: 'lead', label: 'Lead search' },
                { id: 'csv', label: 'Import CSV' },
                { id: 'typed', label: 'Type rows' },
              ] as const"
              :key="option.id"
              type="button"
              class="rounded-xl border px-2 py-2.5 text-center text-xs font-medium sm:px-3 sm:text-sm"
              :class="
                sourceMode === option.id
                  ? 'border-ember/40 bg-ember/10'
                  : 'border-ink/10 hover:bg-ink/5'
              "
              :aria-pressed="sourceMode === option.id"
              @click="sourceMode = option.id"
            >
              {{ option.label }}
            </button>
          </div>
          <div v-if="sourceMode === 'lead'" class="space-y-4">
            <Query
              :query="library"
              :is-empty="(options) => !options.sources.length"
            >
              <template #loading>
                <EnFormSkeleton label="Loading lead providers" />
              </template>
              <template #empty>
                <GEmptyState
                  title="No lead providers are available"
                  description="Import a CSV or type rows to get started."
                >
                  <UButton @click="sourceMode = 'csv'">Import CSV</UButton>
                </GEmptyState>
              </template>
              <template #default="{ data }">
                <EnLeadForm
                  demo
                  :sources="data.sources"
                  :busy="busy"
                  @estimate="estimateLead"
                  @changed="clearLead"
                />
                <template v-if="lead">
                  <EnQuote :quote="lead.quote" unit="possible results" />
                  <UButton :loading="busy" @click="runLead">Yes, run</UButton>
                </template>
              </template>
            </Query>
          </div>
          <EnCsvForm
            v-else-if="sourceMode === 'csv'"
            :names="[]"
            :busy="busy"
            @submit="importCsv"
          />
          <div v-else class="space-y-3">
            <p v-if="typed.length" role="status" class="text-sm text-muted">
              {{ typed.length }} {{ typed.length === 1 ? "row" : "rows" }} ready
              to import.
            </p>
            <EnRowForm
              :key="typed.length"
              :names="Object.keys(typed.at(-1) ?? {})"
              @save="typed.push($event)"
            />
          </div>
          <span
            v-if="sourceMode !== 'typed'"
            class="en-source-controls"
            hidden
          />
        </template>
        <div
          v-else-if="step.id === 'columns'"
          class="divide-y divide-ink/10 rounded-xl border border-ink/10"
        >
          <div
            v-for="(column, index) in demoColumns([])"
            :key="column.name"
            class="flex flex-wrap items-center justify-between gap-2 p-4"
          >
            <span>
              <span class="block font-medium">{{ column.name }}</span>
              <span class="block text-xs text-muted">
                {{
                  [
                    "Tries three email providers in order",
                    "Checks deliverability",
                    "Writes a tailored opening line",
                  ][index]
                }}
              </span>
            </span>
            <Query :query="library">
              <template #loading>
                <Skeleton
                  class="h-5 w-28"
                  :label="`Loading ${column.name} estimate`"
                />
              </template>
              <template #error="{ retry }">
                <UButton size="xs" color="error" variant="ghost" @click="retry">
                  Retry estimates
                </UButton>
              </template>
              <template #default="{ data }">
                <span class="text-sm tabular-nums text-muted">
                  {{
                    data.suggestions.find(({ name }) => name === column.name)
                      ?.cost ?? "Estimate unavailable"
                  }}{{
                    data.suggestions.some(({ name }) => name === column.name)
                      ? " per row"
                      : ""
                  }}
                </span>
              </template>
            </Query>
          </div>
        </div>
        <template v-else>
          <EnSetupRunEstimate
            v-if="!resume"
            :input="quoteInput"
            :busy="wizard.busy.value"
            @confirm="runEnrichment"
          />
          <span class="en-source-controls" hidden />
        </template>
      </template>
      <template #complete>
        <div class="space-y-4">
          <h2 class="text-xl font-semibold">Your sheet is ready</h2>
          <p class="text-muted">
            Review your results, add more rows, or keep building the sheet.
          </p>
          <UButton :to="sheetId ? `/enrichment/${sheetId}` : '/enrichment'">
            Open sheet
          </UButton>
        </div>
      </template>
    </SetupWizard>
  </div>
</template>

<style scoped>
/* These steps supply their own submit controls. */
.en-source-controls + :deep(div) {
  display: none;
}
</style>
