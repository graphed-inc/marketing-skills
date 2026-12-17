import type { AppDatabase } from "@graphed/cloud-sdk";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { estimateColumns, estimateLead, leadRequest } from "./estimate.js";
import type { EstimateInput } from "./inputs.js";
import { MAX_SHEET_ROWS } from "./model-shared.js";
import { cells, rows } from "./tables.js";
import { dependencyOrder, stableHash } from "./plan.js";
import type { Settings } from "./settings-shared.js";
import {
  getSheet,
  quoteSecret,
  readSetup,
  sheetColumns,
  sheetRowCount,
} from "./storage.js";

export async function prepareQuote(
  db: AppDatabase,
  defaults: Settings,
  input: EstimateInput,
) {
  const sheet = await getSheet(db, input.sheetId);
  const [{ settings }, secret] = await Promise.all([
    readSetup(db, defaults),
    quoteSecret(db),
  ]);
  if (input.kind === "lead") {
    const lead = leadRequest(input.source, input.inputs);
    if ((await sheetRowCount(db, sheet.id)) + lead.items > MAX_SHEET_ROWS)
      throw new Error("The search may exceed the sheet's row limit.");
    const estimate = estimateLead(input.source, input.inputs);
    return quoteData(
      estimate,
      settings,
      secret,
      stableHash([input.kind, sheet.id, input.source, lead.body]),
      [],
      [],
      [],
    );
  }
  const columns = await sheetColumns(db, sheet.id);
  if (input.kind === "auto") {
    const column = columns.find(({ id }) => id === input.columnId);
    if (!column) throw new Error("Column not found.");
    return quoteData(
      estimateColumns([column], 1),
      settings,
      secret,
      stableHash([input.kind, sheet.id, column]),
      [],
      [],
      [],
    );
  }
  const targets = [...new Set(input.columnIds)].sort();
  if (targets.some((id) => !columns.some((column) => column.id === id)))
    throw new Error("Choose columns on this sheet.");
  const ordered = dependencyOrder(columns, targets);
  // Only fingerprints and filled cell keys are needed to quote large sheets.
  const selection = await db
    .select({
      id: rows.id,
      fingerprint: sql<string>`pg_catalog.md5(${rows.input}::text)`,
    })
    .from(rows)
    .where(
      and(
        eq(rows.sheetId, sheet.id),
        input.rowIds ? inArray(rows.id, input.rowIds) : undefined,
      ),
    )
    .orderBy(asc(rows.position));
  if (input.rowIds && selection.length !== new Set(input.rowIds).size)
    throw new Error("Choose rows on this sheet.");
  const filled =
    input.mode === "empty" && selection.length
      ? await db
          .select({ rowId: cells.rowId, columnId: cells.columnId })
          .from(cells)
          .where(
            and(
              inArray(
                cells.rowId,
                selection.map(({ id }) => id),
              ),
              inArray(cells.columnId, targets),
              eq(cells.status, "done"),
            ),
          )
      : [];
  const done = new Map<string, number>();
  for (const { rowId } of filled) done.set(rowId, (done.get(rowId) ?? 0) + 1);
  const candidates = selection.filter(
    ({ id }) => (done.get(id) ?? 0) < targets.length,
  );
  return quoteData(
    estimateColumns(ordered, candidates.length),
    settings,
    secret,
    stableHash([
      input.kind,
      sheet.id,
      ordered,
      targets,
      input.mode,
      candidates,
    ]),
    ordered,
    targets,
    candidates.map(({ id }) => id),
  );
}

function quoteData(
  estimate: ReturnType<typeof estimateColumns>,
  settings: Settings,
  secret: string,
  scope: string,
  columns: Awaited<ReturnType<typeof sheetColumns>>,
  targets: string[],
  rowIds: string[],
) {
  const credits = estimate.total.maxCredits;
  return {
    estimate,
    settings,
    secret,
    columns,
    targets,
    rowIds,
    request: {
      scope,
      credits,
      requiresConfirmation: credits > settings.confirmAbove,
    },
  };
}
