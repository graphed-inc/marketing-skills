<script setup lang="ts">
import { ref, watch } from "vue";
import { z } from "zod";
import { numberCredits } from "../../demo-shared";
import {
  PAGE_SIZE,
  type Column,
  type GridRow,
  type JsonObject,
} from "../../model-shared";
import { display } from "../../template-shared";
import type { EnQuote } from "../composables/useEnActions";
import type { EnResult } from "../composables/useEnQuery";

const props = defineProps<{ sheetId: string }>();
const nuxt = useNuxtApp();
const page = ref(0);
const setup = useEnQuery("setup");
const setupState = useQueryState(setup);
const sheet = useEnQuery("sheet", () => ({
  sheetId: props.sheetId,
  page: page.value,
}));
const sheetState = useQueryState(sheet);
const usage = useEnQuery("usage");
const library = useEnQuery("presets");
const rpc = useEnActions();
const { busy, error } = rpc;
const selected = ref<string[]>([]);
const modal = ref<
  | "csv"
  | "row"
  | "column"
  | "cell"
  | "lead"
  | "confirm"
  | "rename"
  | "delete"
  | "delete-column"
  | "delete-rows"
>();
const menu = ref("");
const editing = ref<Column>();
const activeRow = ref<GridRow>();
const activeCell = ref<{ rowId: string; columnId: string; name: string }>();
const message = ref("");
const sheetName = ref("");
let leadRevision = 0;
const confirmation = ref<{
  action: "start-run" | "start-lead-search" | "set-auto-update";
  input: JsonObject;
  quote: EnQuote;
  title: string;
}>();
type Sheet = EnResult<"sheet">;
const layout = ref<{ inputs: number; columns: number; rows: number }>();

function columnNames(data: Sheet) {
  return [...data.inputNames, ...data.columns.map(({ name }) => name)];
}

function allSelected(rows: Sheet["rows"]) {
  return rows.length > 0 && rows.every(({ id }) => selected.value.includes(id));
}

watch(
  sheetState,
  (state) => {
    if (state.state === "success") {
      layout.value = {
        inputs: state.data.inputNames.length,
        columns: state.data.columns.length,
        rows: state.data.sheet.rowCount,
      };
    }
  },
  { immediate: true },
);
const statusLabel: Record<string, string> = {
  empty: "—",
  queued: "Queued",
  running: "Running",
  done: "Done",
  "not-found": "Not found",
  error: "Error",
  "skipped-limit": "Daily limit",
};
const statusClass: Record<string, string> = {
  done: "en-done",
  "not-found": "en-miss",
  error: "en-error",
  "skipped-limit": "en-limit",
  running: "en-limit",
  queued: "en-limit",
};
const columnLabels: Record<Column["kind"], string> = {
  formula: "Formula",
  enrich: "Enrich",
  waterfall: "Waterfall",
  ai: "AI",
  http: "HTTP GET",
};

watch(
  setupState,
  (state) => {
    if (state.state === "success" && state.data.step !== "done")
      void navigateTo("/enrichment/setup");
  },
  { immediate: true },
);

function open(name: typeof modal.value) {
  error.value = "";
  menu.value = "";
  if (modal.value === "lead") clearLead();
  modal.value = name;
}
function close() {
  modal.value = undefined;
  clearLead();
}

function toggleRow(id: string) {
  selected.value = selected.value.includes(id)
    ? selected.value.filter((rowId) => rowId !== id)
    : [...selected.value, id];
}
function togglePage(rows: Sheet["rows"]) {
  const pageRows = rows.map(({ id }) => id);
  selected.value = allSelected(rows)
    ? selected.value.filter((id) => !pageRows.includes(id))
    : [...new Set([...selected.value, ...pageRows])];
}

function inspect(rowId: string, column: Column) {
  activeCell.value = { rowId, columnId: column.id, name: column.name };
  open("cell");
}
function edit(column?: Column) {
  editing.value = column;
  open("column");
}
function rowEditor(row?: GridRow) {
  activeRow.value = row;
  open("row");
}
async function refresh() {
  await Promise.all([sheet.refetch(), usage.refetch()]);
}
function mutate(action: string, input: JsonObject, notice = "") {
  return rpc.perform(async () => {
    await rpc.action(
      action,
      { ...input, sheetId: props.sheetId },
      crypto.randomUUID(),
    );
    close();
    await refresh();
    message.value = notice;
  });
}
function saveColumn(draft: Pick<Column, "name" | "kind" | "config">) {
  const column = editing.value;
  return mutate(
    column ? "update-column" : "add-column",
    { ...draft, ...(column ? { columnId: column.id } : {}) },
    column ? "Column saved." : "Column added.",
  );
}
function saveRow(input: JsonObject) {
  return activeRow.value
    ? mutate("update-row", { rowId: activeRow.value.id, input }, "Row saved.")
    : mutate("add-rows", { rows: [input] }, "Row added.");
}
function promote(data: Sheet, path: string, name: string) {
  if (!activeCell.value) return;
  let unique = name;
  let suffix = 2;
  const names = columnNames(data);
  while (names.includes(unique)) unique = `${name.slice(0, 112)} ${suffix++}`;
  return mutate(
    "promote-field",
    { columnId: activeCell.value.columnId, path, name: unique },
    "Column added.",
  );
}

function clearLead() {
  leadRevision++;
  confirmation.value = undefined;
}

function quoteRun(
  action: NonNullable<typeof confirmation.value>["action"],
  input: JsonObject,
  title: string,
  openDialog = true,
) {
  return rpc.perform(async () => {
    confirmation.value = undefined;
    const revision = leadRevision;
    const quote = await rpc.estimate(input);
    if (action === "start-lead-search" && revision !== leadRevision) return;
    confirmation.value = { action, input, quote, title };
    menu.value = "";
    if (openDialog) modal.value = "confirm";
  });
}
function runColumn(column: Column, mode: "all" | "empty" | "selected") {
  return quoteRun(
    "start-run",
    {
      kind: "column",
      sheetId: props.sheetId,
      columnIds: [column.id],
      mode: mode === "selected" ? "all" : mode,
      ...(mode === "selected" ? { rowIds: selected.value } : {}),
    },
    column.name,
  );
}
function autoUpdate(column: Column) {
  if (column.autoUpdate)
    return mutate(
      "set-auto-update",
      { columnId: column.id, enabled: false },
      "Auto-update disabled.",
    );
  return quoteRun(
    "set-auto-update",
    { kind: "auto", sheetId: props.sheetId, columnId: column.id },
    column.name,
  );
}
function leadEstimate(source: string, inputs: Record<string, string>) {
  return quoteRun(
    "start-lead-search",
    { kind: "lead", sheetId: props.sheetId, source, inputs },
    "Lead search",
    false,
  );
}
function confirm() {
  const request = confirmation.value;
  if (!request) return;
  return rpc.perform(async () => {
    const result = await rpc.action(
      request.action,
      {
        ...request.input,
        token: request.quote.token,
        confirmed: true,
        ...(request.action === "set-auto-update" ? { enabled: true } : {}),
      },
      request.quote.token,
    );
    const run = z
      .object({
        done: z.number().optional(),
        skippedLimit: z.number().optional(),
        rowIds: z.array(z.string()).optional(),
      })
      .safeParse(result);
    const output = run.success ? run.data : {};
    close();
    await refresh();
    message.value =
      request.action === "set-auto-update"
        ? "Auto-update enabled."
        : request.action === "start-lead-search"
          ? `${output.rowIds?.length ?? 0} rows added.`
          : output.skippedLimit
            ? "Daily credit limit reached. Review the remaining cells before running again."
            : `${output.done ?? 0} cells filled.`;
  });
}

function exportCsv(name: string, currentPage = false) {
  return rpc.perform(async () => {
    const { csv } = z.object({ csv: z.string() }).parse(
      await rpc.query("export-csv", {
        sheetId: props.sheetId,
        ...(currentPage ? { page: page.value } : {}),
      }),
    );
    const url = URL.createObjectURL(
      new Blob([csv], { type: "text/csv;charset=utf-8" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = `${name}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
}
function deleteSheet() {
  return rpc.perform(async () => {
    await rpc.action("delete-sheet", { sheetId: props.sheetId });
    nuxt.$graphedQueries.removeQueries(["enrichment/queries/sheets"]);
    await navigateTo("/enrichment");
  });
}
function deleteRows() {
  return rpc.perform(async () => {
    await rpc.action("delete-rows", {
      sheetId: props.sheetId,
      rowIds: selected.value,
    });
    selected.value = [];
    close();
    page.value = 0;
    await refresh();
    message.value = "Rows deleted.";
  });
}
</script>

<template>
  <section class="min-w-0 space-y-5">
    <NuxtLink
      to="/enrichment"
      class="inline-block text-sm font-medium text-muted hover:text-ink"
    >
      ‹ All sheets
    </NuxtLink>
    <Query :query="setup">
      <template #loading>
        <EnSpreadsheetSkeleton :page="page" :layout="layout" />
      </template>
      <template #default="{ data: saved }">
        <Query v-if="saved.step === 'done'" :query="sheet">
          <template #loading>
            <EnSpreadsheetSkeleton :page="page" :layout="layout" />
          </template>
          <template #default="{ data, refreshing }">
            <GPageHeader
              :title="data.sheet.name"
              :description="`${data.sheet.kind === 'people' ? 'People' : 'Companies'} · ${data.sheet.rowCount} ${data.sheet.rowCount === 1 ? 'row' : 'rows'}`"
            >
              <template #actions>
                <UPopover>
                  <UButton color="neutral" variant="outline">
                    Sheet options
                  </UButton>
                  <template #content>
                    <div class="grid gap-1 p-2">
                      <UButton
                        color="neutral"
                        variant="ghost"
                        @click="
                          sheetName = data.sheet.name;
                          open('rename');
                        "
                      >
                        Rename sheet
                      </UButton>
                      <UButton
                        color="neutral"
                        variant="ghost"
                        @click="exportCsv(data.sheet.name, true)"
                      >
                        Export this page
                      </UButton>
                      <UButton
                        color="error"
                        variant="ghost"
                        @click="open('delete')"
                      >
                        Delete sheet
                      </UButton>
                    </div>
                  </template>
                </UPopover>
              </template>
            </GPageHeader>

            <GFrame
              inner-class="min-w-0 overflow-hidden"
              :aria-busy="refreshing"
            >
              <header
                class="flex flex-wrap items-center gap-x-4 gap-y-3 border-b border-ink/10 px-3 py-3 sm:justify-between sm:px-5"
              >
                <div class="flex flex-wrap gap-2">
                  <UButton size="sm" @click="edit()">Add column</UButton>
                  <UButton
                    size="sm"
                    color="neutral"
                    variant="outline"
                    @click="rowEditor()"
                  >
                    Add row
                  </UButton>
                  <UButton
                    size="sm"
                    color="neutral"
                    variant="outline"
                    @click="open('csv')"
                  >
                    Import CSV
                  </UButton>
                  <UButton
                    size="sm"
                    color="neutral"
                    variant="outline"
                    @click="open('lead')"
                  >
                    Find leads
                  </UButton>
                  <UButton
                    size="sm"
                    color="neutral"
                    variant="ghost"
                    @click="exportCsv(data.sheet.name)"
                  >
                    Export CSV
                  </UButton>
                </div>
                <Query :query="usage">
                  <template #loading>
                    <Skeleton class="h-4 w-40" label="Loading credit usage" />
                  </template>
                  <template #error="{ retry }">
                    <UButton
                      size="xs"
                      color="error"
                      variant="ghost"
                      @click="retry"
                    >
                      Retry credit usage
                    </UButton>
                  </template>
                  <template #default="{ data: credits }">
                    <span class="text-xs font-medium tabular-nums text-muted">
                      {{ numberCredits(credits.credits) }} /
                      {{ credits.dailyCreditLimit }} credits billed today
                    </span>
                  </template>
                </Query>
              </header>
              <div
                v-if="selected.length || message || (error && !modal)"
                class="flex min-h-10 flex-wrap items-center gap-3 border-b border-ink/10 px-4 py-2 text-sm"
              >
                <template v-if="selected.length">
                  <span class="font-medium">
                    {{ selected.length }} selected
                  </span>
                  <UButton
                    size="xs"
                    color="neutral"
                    variant="ghost"
                    @click="selected = []"
                  >
                    Clear selection
                  </UButton>
                  <UButton
                    size="xs"
                    color="error"
                    variant="ghost"
                    @click="open('delete-rows')"
                  >
                    Delete rows
                  </UButton>
                </template>
                <span v-if="message" role="status" class="text-muted">
                  {{ message }}
                </span>
                <span v-if="error && !modal" role="alert" class="text-error">
                  {{ error }}
                </span>
              </div>
              <p
                v-if="data.inputNames.length + data.columns.length > 1"
                class="border-b border-ink/10 px-3 py-2 text-xs text-muted sm:hidden"
              >
                Scroll sideways to see more columns.
              </p>
              <div
                v-if="
                  data.rows.length ||
                  data.inputNames.length ||
                  data.columns.length
                "
                class="en-grid"
                tabindex="0"
                aria-label="Scrollable sheet"
              >
                <table
                  aria-label="Enrichment spreadsheet"
                  class="w-full border-separate border-spacing-0 text-sm"
                >
                  <thead>
                    <tr>
                      <th scope="col" class="en-index">
                        <input
                          type="checkbox"
                          aria-label="Select all rows on this page"
                          :checked="allSelected(data.rows)"
                          @change="togglePage(data.rows)"
                        />
                      </th>
                      <th
                        v-for="(name, index) in data.inputNames"
                        :key="name"
                        scope="col"
                        class="en-head"
                        :class="{ 'en-first': index === 0 }"
                      >
                        <span>{{ name }}</span>
                        <small>Input</small>
                      </th>
                      <th
                        v-for="column in data.columns"
                        :key="column.id"
                        scope="col"
                        class="en-head"
                      >
                        <UPopover
                          :open="menu === column.id"
                          @update:open="menu = $event ? column.id : ''"
                        >
                          <button
                            type="button"
                            class="flex w-full items-start justify-between gap-2 text-left hover:text-ember-ink"
                            :aria-label="`Column options for ${column.name}`"
                          >
                            <span class="min-w-0">
                              <span class="block truncate">
                                {{ column.name }}
                              </span>
                              <small>
                                {{ columnLabels[column.kind] }}
                                <span v-if="column.autoUpdate">
                                  · Auto-update
                                </span>
                              </small>
                            </span>
                            <span aria-hidden="true" class="text-muted">⌄</span>
                          </button>
                          <template #content>
                            <div class="grid gap-1 p-2">
                              <UButton
                                color="neutral"
                                variant="ghost"
                                :loading="busy"
                                @click="runColumn(column, 'all')"
                              >
                                Run on all rows
                              </UButton>
                              <UButton
                                color="neutral"
                                variant="ghost"
                                @click="runColumn(column, 'empty')"
                              >
                                Run on empty rows
                              </UButton>
                              <UButton
                                color="neutral"
                                variant="ghost"
                                :disabled="!selected.length"
                                @click="runColumn(column, 'selected')"
                              >
                                Run on selected rows
                              </UButton>
                              <UButton
                                color="neutral"
                                variant="ghost"
                                @click="autoUpdate(column)"
                              >
                                {{
                                  column.autoUpdate
                                    ? "Disable auto-update"
                                    : "Enable auto-update"
                                }}
                              </UButton>
                              <UButton
                                color="neutral"
                                variant="ghost"
                                @click="edit(column)"
                              >
                                Edit column
                              </UButton>
                              <UButton
                                color="error"
                                variant="ghost"
                                @click="
                                  editing = column;
                                  open('delete-column');
                                "
                              >
                                Delete column
                              </UButton>
                            </div>
                          </template>
                        </UPopover>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr
                      v-for="(row, index) in data.rows"
                      :key="row.id"
                      :class="{ 'en-selected': selected.includes(row.id) }"
                    >
                      <th scope="row" class="en-index">
                        <input
                          type="checkbox"
                          :aria-label="`Select row ${page * PAGE_SIZE + index + 1}`"
                          :checked="selected.includes(row.id)"
                          @change="toggleRow(row.id)"
                        />
                        <button
                          type="button"
                          class="ml-2 rounded px-0.5 text-xs tabular-nums text-muted hover:text-ink"
                          :aria-label="`Edit row ${page * PAGE_SIZE + index + 1}`"
                          @click="rowEditor(row)"
                        >
                          {{ page * PAGE_SIZE + index + 1 }}
                        </button>
                      </th>
                      <td
                        v-for="(name, inputIndex) in data.inputNames"
                        :key="name"
                        class="en-input"
                        :class="{ 'en-first': inputIndex === 0 }"
                      >
                        <span class="block truncate">
                          {{
                            display(
                              Object.hasOwn(row.input, name)
                                ? row.input[name]
                                : null,
                            )
                          }}
                        </span>
                      </td>
                      <td v-for="column in data.columns" :key="column.id">
                        <button
                          type="button"
                          class="en-cell"
                          @click="inspect(row.id, column)"
                        >
                          <span
                            v-if="
                              row.cells[column.id]?.value &&
                              row.cells[column.id]?.status === 'done'
                            "
                            class="block truncate"
                          >
                            {{ row.cells[column.id]?.value }}
                          </span>
                          <span
                            v-else
                            class="en-status"
                            :class="
                              statusClass[
                                row.cells[column.id]?.status ?? 'empty'
                              ]
                            "
                          >
                            {{
                              statusLabel[
                                row.cells[column.id]?.status ?? "empty"
                              ]
                            }}
                          </span>
                        </button>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <div v-if="data.rows.length === 0" class="p-6">
                <GEmptyState
                  v-if="data.sheet.rowCount === 0"
                  title="No rows yet"
                  description="Type a row, import a CSV, or run a lead search."
                >
                  <UButton @click="rowEditor()">Add row</UButton>
                </GEmptyState>
                <GEmptyState
                  v-else
                  title="No rows on this page"
                  description="Go back to see the remaining rows."
                >
                  <UButton @click="page = 0">Go to first page</UButton>
                </GEmptyState>
              </div>
              <footer
                class="flex flex-wrap items-center justify-between gap-3 border-t border-ink/10 px-4 py-3 text-sm text-muted"
              >
                <span v-if="data.rows.length">
                  {{ page * PAGE_SIZE + 1 }}–{{
                    page * PAGE_SIZE + data.rows.length
                  }}
                  of {{ data.sheet.rowCount }} rows
                </span>
                <span v-else>
                  {{ data.sheet.rowCount }}
                  {{ data.sheet.rowCount === 1 ? "row" : "rows" }}
                </span>
                <div class="flex gap-2">
                  <UButton
                    size="xs"
                    color="neutral"
                    variant="outline"
                    :disabled="page === 0"
                    @click="page--"
                  >
                    Previous
                  </UButton>
                  <UButton
                    size="xs"
                    color="neutral"
                    variant="outline"
                    :disabled="!data.hasMore"
                    @click="page++"
                  >
                    Next
                  </UButton>
                </div>
              </footer>
            </GFrame>

            <USlideover
              :open="modal === 'cell'"
              title="Cell result"
              @update:open="!$event && close()"
            >
              <template #body>
                <p v-if="error" role="alert" class="mb-4 text-error">
                  {{ error }}
                </p>
                <EnCellDrawer
                  v-if="activeCell && modal === 'cell'"
                  :key="`${activeCell.rowId}:${activeCell.columnId}`"
                  :sheet-id="sheetId"
                  :row-id="activeCell.rowId"
                  :column-id="activeCell.columnId"
                  :column-name="activeCell.name"
                  @promote="(path, name) => promote(data, path, name)"
                />
              </template>
            </USlideover>
            <USlideover
              :open="modal === 'column'"
              :title="editing ? 'Edit column' : 'Add column'"
              @update:open="!$event && close()"
            >
              <template #body>
                <p v-if="error" role="alert" class="mb-4 text-error">
                  {{ error }}
                </p>
                <Query v-if="modal === 'column'" :query="library">
                  <template #loading>
                    <div
                      class="space-y-4"
                      role="status"
                      aria-label="Loading column templates"
                      aria-busy="true"
                    >
                      <template v-if="editing">
                        <div v-for="field in 3" :key="field" class="space-y-1">
                          <Skeleton class="h-5 w-24" decorative />
                          <Skeleton class="h-8 w-full" decorative />
                        </div>
                        <Skeleton class="h-8 w-28" decorative />
                      </template>
                      <div v-else class="space-y-2">
                        <Skeleton class="h-6 w-32" decorative />
                        <SkeletonText
                          v-for="card in 5"
                          :key="card"
                          :lines="2"
                          class="rounded-xl border border-ink/10 p-3"
                          decorative
                        />
                      </div>
                    </div>
                  </template>
                  <template #default="{ data: options }">
                    <EnColumnForm
                      :existing="editing"
                      :presets="options.presets"
                      :names="columnNames(data)"
                      :busy="busy"
                      @save="saveColumn"
                    />
                  </template>
                </Query>
              </template>
            </USlideover>
            <USlideover
              :open="modal === 'csv'"
              title="Import CSV"
              @update:open="!$event && close()"
            >
              <template #body>
                <p v-if="error" role="alert" class="mb-4 text-error">
                  {{ error }}
                </p>
                <EnCsvForm
                  v-if="modal === 'csv'"
                  :names="data.inputNames"
                  :busy="busy"
                  @submit="
                    (csv, mapping) =>
                      mutate('import-csv', { csv, mapping }, 'CSV imported.')
                  "
                />
              </template>
            </USlideover>
            <USlideover
              :open="modal === 'row'"
              :title="activeRow ? 'Edit row' : 'Add row'"
              @update:open="!$event && close()"
            >
              <template #body>
                <p v-if="error" role="alert" class="mb-4 text-error">
                  {{ error }}
                </p>
                <EnRowForm
                  v-if="modal === 'row'"
                  :names="data.inputNames"
                  :busy="busy"
                  :input="activeRow?.input"
                  @save="saveRow"
                />
              </template>
            </USlideover>
            <USlideover
              :open="modal === 'lead'"
              title="Find leads"
              @update:open="!$event && close()"
            >
              <template #body>
                <div class="space-y-4">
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
                        description="Add rows manually or import a CSV to build your sheet."
                      >
                        <UButton @click="open('csv')">Import CSV</UButton>
                      </GEmptyState>
                    </template>
                    <template #default="{ data: options }">
                      <EnLeadForm
                        :sources="options.sources"
                        :busy="busy"
                        @estimate="leadEstimate"
                        @changed="clearLead"
                      />
                      <template v-if="confirmation">
                        <EnQuote
                          :quote="confirmation.quote"
                          unit="possible results"
                        />
                        <UButton :loading="busy" @click="confirm">
                          Yes, run
                        </UButton>
                      </template>
                    </template>
                  </Query>
                  <p v-if="error" role="alert" class="text-error">
                    {{ error }}
                  </p>
                </div>
              </template>
            </USlideover>
            <UModal
              :open="modal === 'confirm'"
              :title="
                confirmation?.action === 'set-auto-update'
                  ? 'Confirm auto-update'
                  : 'Confirm column run'
              "
              @update:open="!$event && close()"
            >
              <template #body>
                <div v-if="confirmation" class="space-y-4">
                  <p class="font-medium">{{ confirmation.title }}</p>
                  <EnQuote
                    :quote="confirmation.quote"
                    :auto="confirmation.action === 'set-auto-update'"
                  />
                  <p v-if="error" role="alert" class="text-error">
                    {{ error }}
                  </p>
                  <div class="flex gap-2">
                    <UButton :loading="busy" @click="confirm">Yes, run</UButton>
                    <UButton
                      color="neutral"
                      variant="outline"
                      :disabled="busy"
                      @click="close"
                    >
                      Cancel
                    </UButton>
                  </div>
                </div>
              </template>
            </UModal>
            <UModal
              :open="modal === 'rename'"
              title="Rename sheet"
              @update:open="!$event && close()"
            >
              <template #body>
                <form
                  class="space-y-4"
                  @submit.prevent="mutate('rename-sheet', { name: sheetName })"
                >
                  <label class="block space-y-1 text-sm">
                    <span>Sheet name</span>
                    <UInput
                      v-model="sheetName"
                      required
                      class="w-full"
                      maxlength="120"
                    />
                  </label>
                  <p v-if="error" role="alert" class="text-error">
                    {{ error }}
                  </p>
                  <UButton type="submit" :loading="busy">Save name</UButton>
                </form>
              </template>
            </UModal>
            <UModal
              :open="
                modal === 'delete' ||
                modal === 'delete-column' ||
                modal === 'delete-rows'
              "
              :title="
                modal === 'delete'
                  ? 'Delete sheet?'
                  : modal === 'delete-column'
                    ? 'Delete column?'
                    : 'Delete selected rows?'
              "
              @update:open="!$event && close()"
            >
              <template #body>
                <div class="space-y-4">
                  <p class="text-muted">
                    This also removes the saved cell results.
                  </p>
                  <p v-if="error" role="alert" class="text-error">
                    {{ error }}
                  </p>
                  <UButton
                    color="error"
                    :loading="busy"
                    @click="
                      modal === 'delete'
                        ? deleteSheet()
                        : modal === 'delete-rows'
                          ? deleteRows()
                          : editing &&
                            mutate('delete-column', { columnId: editing.id })
                    "
                  >
                    Delete
                  </UButton>
                  <UButton
                    class="ml-2"
                    color="neutral"
                    variant="outline"
                    @click="close"
                  >
                    Cancel
                  </UButton>
                </div>
              </template>
            </UModal>
          </template>
        </Query>
      </template>
    </Query>
  </section>
</template>

<style scoped>
.en-grid {
  max-height: min(64vh, 670px);
  overflow: auto;
  overscroll-behavior: contain;
}
.en-grid table {
  min-width: max-content;
  text-align: left;
}
.en-grid th,
.en-grid td {
  border-bottom: 1px solid color-mix(in srgb, var(--color-ink) 10%, transparent);
  border-right: 1px solid color-mix(in srgb, var(--color-ink) 9%, transparent);
}
.en-grid thead th {
  position: sticky;
  top: 0;
  z-index: 2;
  background: var(--color-paper);
  vertical-align: top;
}
.en-grid tbody tr:last-child > * {
  border-bottom: 0;
}
.en-head {
  padding: 10px 12px;
  width: 166px;
  min-width: 166px;
  max-width: 166px;
  font-weight: 600;
}
.en-head small {
  display: block;
  color: var(--ui-text-muted);
  font-weight: 400;
  font-size: 11px;
  margin-top: 2px;
}
.en-grid .en-index {
  position: sticky;
  left: 0;
  z-index: 1;
  padding: 0 8px;
  min-width: 61px;
  width: 61px;
  background: var(--color-paper);
  white-space: nowrap;
  vertical-align: middle;
}
.en-grid thead .en-index {
  z-index: 3;
}
.en-grid .en-first {
  position: sticky;
  left: 61px;
  z-index: 1;
  background: var(--color-paper);
}
.en-grid thead .en-first {
  z-index: 3;
}
@media (max-width: 639px) {
  .en-grid .en-first {
    width: 135px;
    min-width: 135px;
    max-width: 135px;
  }
}
.en-index input {
  accent-color: var(--color-ember);
  vertical-align: middle;
}
.en-cell,
.en-input {
  width: 166px;
  max-width: 166px;
  min-height: 40px;
  padding: 8px 12px;
  text-align: left;
}
.en-cell:hover {
  background: color-mix(in srgb, var(--color-ink) 5%, transparent);
}
.en-cell:focus-visible,
.en-grid:focus-visible {
  outline: 2px solid var(--color-ember);
  outline-offset: -2px;
}
.en-selected > * {
  box-shadow: inset 0 0 0 100vmax
    color-mix(in srgb, var(--color-ember) 7%, transparent);
}
.en-status {
  color: var(--ui-text-muted);
  font-size: 12px;
}
.en-error,
.en-miss,
.en-limit,
.en-done {
  display: inline-block;
  border-radius: 5px;
  padding: 1px 6px;
}
.en-error {
  color: var(--ui-error);
  background: color-mix(in srgb, var(--ui-error) 10%, transparent);
}
.en-miss {
  background: color-mix(in srgb, var(--color-ink) 7%, transparent);
}
.en-limit {
  color: var(--color-ember-ink);
  background: color-mix(in srgb, var(--color-ember) 9%, transparent);
}
.en-done {
  color: var(--ui-success);
}
</style>
