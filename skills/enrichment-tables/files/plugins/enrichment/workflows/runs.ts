import { preserveToolResult, unwrapToolResult } from "../tool-error.js";
import { withStepContext } from "@graphed/cloud-sdk";
import { and, eq, inArray } from "drizzle-orm";
import { getWorkflowMetadata } from "workflow";
import type { z } from "zod";
import { microsPerCredit } from "../ai-cost.js";
import { leadRequest } from "../estimate.js";
import {
  executeRows,
  paid,
  type PaidRequest,
  type RunStore,
  type RunTools,
  type Settled,
} from "../execution.js";
import type {
  addRows,
  importCsv,
  leadSearch,
  startRun,
  updateRow,
} from "../inputs.js";
import { claimQuote, reserve, settle } from "../ledger.js";
import {
  PAGE_SIZE,
  type Cell,
  type Json,
  type JsonObject,
} from "../model-shared.js";
import { identifyCell } from "../plan.js";
import { authorize } from "../quote.js";
import { prepareQuote } from "../quotes-storage.js";
import {
  settings as settingsSchema,
  type Settings,
} from "../settings-shared.js";
import {
  acquireRun,
  appendRows,
  csvRows,
  lock,
  readSetup,
  releaseRun,
  renewRun,
  sheetColumns,
  sheetRows,
  updateInputNames,
} from "../storage.js";
import { cells, rows } from "../tables.js";
import { savePendingRun, settleEndedRuns } from "./held-calls.js";
import { reconcileBilling } from "./reconcile-billing.js";
import { getPath } from "../template-shared.js";
import { toolCredits } from "../rates.js";

function step<T>(run: Parameters<typeof withStepContext<T, Settings>>[0]) {
  return withStepContext(run);
}

async function acquire() {
  "use step";
  const { workflowRunId } = getWorkflowMetadata();
  await step(({ db }) => acquireRun(db, workflowRunId));
  return workflowRunId;
}

async function release(workflowRunId: string) {
  "use step";
  await step(({ db }) => releaseRun(db, workflowRunId));
}

async function withRun<T>(run: () => Promise<T>) {
  const owner = await acquire();
  try {
    return await run();
  } finally {
    await reconcileBilling();
    await release(owner);
  }
}

async function identify(...input: Parameters<RunStore["identify"]>) {
  "use step";
  return identifyCell(...input);
}

async function read(rowId: string, columnId: string) {
  "use step";
  return step(async ({ db }) => {
    const [cell] = await db
      .select()
      .from(cells)
      .where(and(eq(cells.rowId, rowId), eq(cells.columnId, columnId)));
    return cell;
  });
}

async function write(cell: Cell) {
  "use step";
  await step(async ({ db }) => {
    await renewRun(db, cell.runId);
    const { rowId, columnId, ...data } = cell;
    await db
      .insert(cells)
      .values({ rowId, columnId, ...data })
      .onConflictDoUpdate({ target: [cells.rowId, cells.columnId], set: data });
  });
}

async function reserveCall(request: PaidRequest, limitMicros: number) {
  "use step";
  return step(({ db, settings }) =>
    reserve(db, settingsSchema.parse(settings), request, limitMicros),
  );
}

/** Calls left by cancelled runs may be all that fills the budget. */
async function reserveWithinBudget(request: PaidRequest, limitMicros: number) {
  const reserved = await reserveCall(request, limitMicros);
  if (reserved.state !== "budget") return reserved;
  await settleEndedRuns();
  return reserveCall(request, limitMicros);
}

async function settleCall(response: Settled) {
  "use step";
  await step(({ db }) => settle(db, response));
}

async function publicFetch(url: string) {
  "use step";
  return step(({ tools }) => tools.fetch.public(url));
}

function executionStore(): RunStore {
  return {
    identify,
    read,
    write,
    reserve: reserveWithinBudget,
    settle: settleCall,
  };
}

async function callProvider(
  ...[tool, input, attempt]: Parameters<RunTools["call"]>
) {
  "use step";
  return savePendingRun(attempt, () =>
    step(({ tools }) => preserveToolResult(() => tools.call(tool, input))),
  );
}

async function callModel(...[input, attempt]: Parameters<RunTools["llm"]>) {
  "use step";
  return savePendingRun(attempt, () =>
    step(({ tools }) => preserveToolResult(() => tools.llm(input))),
  );
}

function executionTools(): RunTools {
  return {
    call: (...input) => callProvider(...input).then(unwrapToolResult),
    llm: (...input) => callModel(...input).then(unwrapToolResult),
    publicFetch,
  };
}

async function prepareManual(input: z.output<typeof startRun>) {
  "use step";
  return step(async ({ db, settings }) => {
    const { workflowRunId } = getWorkflowMetadata();
    const prepared = await prepareQuote(
      db,
      settingsSchema.parse(settings),
      input,
    );
    const permission = authorize(
      prepared.secret,
      prepared.request,
      input.token,
      input.confirmed,
    );
    await claimQuote(db, permission.key, workflowRunId);
    if (prepared.rowIds.length && prepared.targets.length)
      for (let index = 0; index < prepared.rowIds.length; index += 100) {
        const values: Cell[] = prepared.rowIds
          .slice(index, index + 100)
          .flatMap((rowId) =>
            prepared.targets.map((columnId) => ({
              rowId,
              columnId,
              status: "queued",
              value: "",
              result: null,
              billedMicros: 0,
              runId: workflowRunId,
              attemptKey: "",
              inputHash: "",
              error: null,
            })),
          );
        await db.insert(cells).values(values).onConflictDoNothing();
      }
    return {
      permission,
      columns: prepared.columns,
      rowIds: prepared.rowIds,
      targets: prepared.targets,
      limit: prepared.settings.dailyCreditLimit,
      workflowRunId,
    };
  });
}

async function readRows(sheetId: string, ids: string[]) {
  "use step";
  return step(({ db }) => sheetRows(db, sheetId, ids));
}

export async function columnWorkflow(input: z.output<typeof startRun>) {
  "use workflow";
  return withRun(async () => {
    const { columns, rowIds, targets, permission, limit, workflowRunId } =
      await prepareManual(input);
    let done = 0;
    let skippedLimit = 0;
    let limited = false;
    for (let offset = 0; offset < rowIds.length; offset += PAGE_SIZE) {
      const batch = await readRows(
        input.sheetId,
        rowIds.slice(offset, offset + PAGE_SIZE),
      );
      const plan = {
        columns,
        rows: batch,
        targets,
        mode: input.mode,
        key: permission.key,
      };
      const result = await executeRows(
        plan,
        permission,
        limit,
        executionStore(),
        executionTools(),
        workflowRunId,
        limited,
      );
      done += result.done;
      skippedLimit += result.skippedLimit;
      limited = result.limited;
    }
    return { done, skippedLimit, rowCount: rowIds.length };
  });
}

async function prepareLead(input: z.output<typeof leadSearch>) {
  "use step";
  return step(async ({ db, settings }) => {
    const { workflowRunId } = getWorkflowMetadata();
    const prepared = await prepareQuote(
      db,
      settingsSchema.parse(settings),
      input,
    );
    const permission = authorize(
      prepared.secret,
      prepared.request,
      input.token,
      input.confirmed,
    );
    await claimQuote(db, permission.key, workflowRunId);
    const { source, body, items, credits, pages } = leadRequest(
      input.source,
      input.inputs,
    );
    return {
      body,
      items,
      pages,
      tool: source.tool,
      micros: Math.ceil(credits * microsPerCredit),
      limit: Math.floor(prepared.settings.dailyCreditLimit * microsPerCredit),
      key: `lead:${permission.key}`,
      runId: workflowRunId,
    };
  });
}

function leadValues(item: Json, columns: Record<string, string>): JsonObject {
  return Object.fromEntries(
    Object.entries(columns).map(([column, path]) => [
      column,
      getPath(item, path) ?? "",
    ]),
  );
}

async function importLeads(
  input: z.output<typeof leadSearch>,
  output: Json,
  key: string,
  items: number,
  projectedRows?: JsonObject[],
) {
  "use step";
  return step(async ({ db }) => {
    if (projectedRows) return appendRows(db, input.sheetId, projectedRows, key);
    const { source } = leadRequest(input.source, input.inputs);
    const values = source
      .items(output)
      .slice(0, items)
      .map((item) => leadValues(item, source.columns));
    return appendRows(db, input.sheetId, values, key);
  });
}

export async function leadWorkflow(input: z.output<typeof leadSearch>) {
  "use workflow";
  return withRun(async () => {
    const { body, items, pages, limit, ...request } = await prepareLead(input);
    const { source } = leadRequest(input.source, input.inputs);
    const batches = pages ?? [{ body, items }];
    const leads: JsonObject[] = [];
    const places = new Set<string>();
    let billedMicros = 0;
    for (const [index, page] of batches.entries()) {
      const pageRequest =
        batches.length === 1
          ? request
          : {
              ...request,
              key: `${request.key}:page:${index}`,
              micros: Math.ceil(
                toolCredits(request.tool, page.items) * microsPerCredit,
              ),
            };
      const result = await paid(executionStore(), pageRequest, limit, () =>
        callProvider(request.tool, page.body, pageRequest.key).then(
          unwrapToolResult,
        ),
      );
      if (result.error !== null) throw new Error(result.error);
      billedMicros += result.billedMicros ?? 0;
      const matches = source.items(result.result).slice(0, page.items);
      for (const item of matches) {
        const place =
          input.source === "google_maps"
            ? (getPath(item, "placeId") ?? getPath(item, "url"))
            : null;
        if (typeof place === "string" && place) {
          if (places.has(place)) continue;
          places.add(place);
        }
        leads.push(leadValues(item, source.columns));
      }
      if (input.source === "getleads_people" && matches.length < page.items)
        break;
    }
    const rowIds = await importLeads(input, null, request.key, items, leads);
    await automatic(input.sheetId, rowIds, request.runId);
    return { rowIds, billedMicros };
  });
}

async function prepareAutomatic(sheetId: string, ids: string[]) {
  "use step";
  return step(async ({ db, settings }) => {
    const columns = await sheetColumns(db, sheetId);
    const targets = columns
      .filter((column) => column.autoUpdate)
      .map(({ id }) => id);
    if (!targets.length || !ids.length) return null;
    const saved = await readSetup(db, settingsSchema.parse(settings));
    return { columns, targets, limit: saved.settings.dailyCreditLimit };
  });
}

async function automatic(sheetId: string, ids: string[], runId: string) {
  const prepared = await prepareAutomatic(sheetId, ids);
  if (!prepared) return;
  const { columns, targets, limit } = prepared;
  let limited = false;
  for (let offset = 0; offset < ids.length; offset += PAGE_SIZE) {
    const selected = await readRows(
      sheetId,
      ids.slice(offset, offset + PAGE_SIZE),
    );
    const result = await executeRows(
      { columns, targets, rows: selected, mode: "auto", key: runId },
      { mode: "automatic" },
      limit,
      executionStore(),
      executionTools(),
      runId,
      limited,
    );
    limited = result.limited;
  }
}

async function putRows(sheetId: string, input: JsonObject[]) {
  "use step";
  return step(async ({ db }) => {
    const { workflowRunId } = getWorkflowMetadata();
    return {
      rowIds: await appendRows(db, sheetId, input, workflowRunId),
      workflowRunId,
    };
  });
}

async function putCsv(input: z.output<typeof importCsv>) {
  "use step";
  return step(async ({ db }) => {
    const { workflowRunId } = getWorkflowMetadata();
    const values = csvRows(input.csv, input.mapping);
    return {
      rowIds: await appendRows(db, input.sheetId, values, workflowRunId),
      workflowRunId,
    };
  });
}

async function editRow(input: z.output<typeof updateRow>) {
  "use step";
  return step(async ({ db }) => {
    await lock(db);
    await updateInputNames(db, input.sheetId, [input.input]);
    const [updated] = await db
      .update(rows)
      .set({ input: input.input })
      .where(
        and(eq(rows.sheetId, input.sheetId), inArray(rows.id, [input.rowId])),
      )
      .returning({ id: rows.id });
    if (!updated) throw new Error("Row not found.");
    return getWorkflowMetadata().workflowRunId;
  });
}

export async function addRowsWorkflow(input: z.output<typeof addRows>) {
  "use workflow";
  return withRun(async () => {
    const { rowIds, workflowRunId } = await putRows(input.sheetId, input.rows);
    await automatic(input.sheetId, rowIds, workflowRunId);
    return { rowIds };
  });
}

export async function importWorkflow(input: z.output<typeof importCsv>) {
  "use workflow";
  return withRun(async () => {
    const { rowIds, workflowRunId } = await putCsv(input);
    await automatic(input.sheetId, rowIds, workflowRunId);
    return { rowIds };
  });
}

export async function updateRowWorkflow(input: z.output<typeof updateRow>) {
  "use workflow";
  return withRun(async () => {
    const runId = await editRow(input);
    await automatic(input.sheetId, [input.rowId], runId);
    return { rowIds: [input.rowId] };
  });
}
