import { randomBytes, randomUUID } from "node:crypto";
import type { AppDatabase } from "@graphed/cloud-sdk";
import { and, asc, count, eq, inArray, sql } from "drizzle-orm";
import { readColumn } from "./config.js";
import { estimateColumns } from "./estimate.js";
import { compileFormula } from "./formula.js";
import { inputValues } from "./inputs.js";
import {
  MAX_COLUMNS,
  MAX_IMPORT_ROWS,
  MAX_SHEET_ROWS,
  type Column,
  type JsonObject,
} from "./model-shared.js";
import { dependencyOrder, stableHash } from "./plan.js";
import type { Settings } from "./settings-shared.js";
import { renameTokens, parseCsv } from "./template-shared.js";
import { columns, rows, setup, sheets, cells } from "./tables.js";

export async function lock(db: AppDatabase) {
  await db.execute(
    sql`SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('enrichment:mutations'))`,
  );
}

// The stored lease protects sheet writes and provider admission even when
// concurrent action deliveries reach the App.
const leaseDuration = 60 * 60_000;

async function activeRun(db: AppDatabase) {
  const [record] = await db
    .select({
      owner: setup.activeRunId,
      until: setup.activeUntil,
      // A cancelled run stops before it can release its lease.
      ended: sql<boolean>`EXISTS (
        SELECT 1 FROM workflow.workflow_runs AS run
        WHERE run.id = ${setup.activeRunId}
          AND run.status IN ('completed', 'failed', 'cancelled'))`,
    })
    .from(setup)
    .where(eq(setup.id, "default"));
  return record?.until && Date.parse(record.until) > Date.now() && !record.ended
    ? record.owner
    : null;
}

export async function assertIdle(db: AppDatabase) {
  await lock(db);
  if (await activeRun(db))
    throw new Error(
      "Wait for the current Enrichment run before changing the sheet.",
    );
}

export async function acquireRun(db: AppDatabase, id: string) {
  await lock(db);
  await ensureSetup(db);
  const owner = await activeRun(db);
  if (owner && owner !== id)
    throw new Error(
      "Another Enrichment run is active. Request a new estimate when it finishes.",
    );
  await db
    .update(setup)
    .set({
      activeRunId: id,
      activeUntil: new Date(Date.now() + leaseDuration).toISOString(),
    })
    .where(eq(setup.id, "default"));
}

export async function renewRun(db: AppDatabase, id: string) {
  await lock(db);
  if ((await activeRun(db)) !== id)
    throw new Error("The Enrichment run lease expired. Start a new run.");
  await db
    .update(setup)
    .set({ activeUntil: new Date(Date.now() + leaseDuration).toISOString() })
    .where(eq(setup.activeRunId, id));
}

export async function releaseRun(db: AppDatabase, id: string) {
  await lock(db);
  await db
    .update(setup)
    .set({ activeRunId: null, activeUntil: null })
    .where(eq(setup.activeRunId, id));
}

export async function readSetup(db: AppDatabase, defaults: Settings) {
  const [saved] = await db.select().from(setup).where(eq(setup.id, "default"));
  return {
    step: saved?.step ?? "source",
    sheetId: saved?.sheetId ?? "",
    columnIds: saved?.columnIds ?? [],
    pending: saved?.pending ?? null,
    settings: saved?.settings ?? defaults,
  };
}

export async function ensureSetup(db: AppDatabase) {
  await db
    .insert(setup)
    .values({ id: "default", quoteSecret: randomBytes(32).toString("hex") })
    .onConflictDoNothing();
}

export async function quoteSecret(db: AppDatabase) {
  const [saved] = await db
    .select({ secret: setup.quoteSecret })
    .from(setup)
    .where(eq(setup.id, "default"));
  if (!saved) throw new Error("Create a sheet before requesting an estimate.");
  return saved.secret;
}

export async function getSheet(db: AppDatabase, id: string) {
  const [sheet] = await db.select().from(sheets).where(eq(sheets.id, id));
  if (!sheet) throw new Error("Sheet not found.");
  return sheet;
}

export function sheetColumns(db: AppDatabase, id: string) {
  return db
    .select()
    .from(columns)
    .where(eq(columns.sheetId, id))
    .orderBy(asc(columns.position));
}

export function sheetRows(db: AppDatabase, id: string, filter?: string[]) {
  const restriction = filter
    ? and(eq(rows.sheetId, id), inArray(rows.id, filter))
    : eq(rows.sheetId, id);
  return db.select().from(rows).where(restriction).orderBy(asc(rows.position));
}

export async function sheetRowCount(db: AppDatabase, id: string) {
  const [entry] = await db
    .select({ count: count() })
    .from(rows)
    .where(eq(rows.sheetId, id));
  return entry?.count ?? 0;
}

export async function columnCells(
  db: AppDatabase,
  columnId: string,
  ids: string[],
) {
  if (!ids.length) return [];
  return db
    .select()
    .from(cells)
    .where(and(eq(cells.columnId, columnId), inArray(cells.rowId, ids)));
}

export function csvRows(csv: string, mapping: Record<string, string>) {
  const [head, ...values] = parseCsv(csv);
  if (!head?.length || !values.length)
    throw new Error("Include a CSV header and at least one row.");
  if (values.length > MAX_IMPORT_ROWS)
    throw new Error(`You can import up to ${MAX_IMPORT_ROWS} rows at a time.`);
  const fields = Object.entries(mapping).filter(([, field]) => field !== "");
  if (
    !fields.length ||
    new Set(fields.map(([, field]) => field)).size !== fields.length
  )
    throw new Error("Map at least one CSV field and use unique column names.");
  if (fields.some(([index]) => Number(index) >= head.length))
    throw new Error("Map fields from this CSV header.");
  return values.map((row) =>
    inputValues.parse(
      Object.fromEntries(
        fields.map(([index, field]) => [field, row[Number(index)] ?? ""]),
      ),
    ),
  );
}

export async function updateInputNames(
  db: AppDatabase,
  id: string,
  input: JsonObject[],
) {
  const sheet = await getSheet(db, id);
  const existing = await sheetColumns(db, id);
  const names = [
    ...new Set([
      ...sheet.inputNames,
      ...input.flatMap((row) => Object.keys(row)),
    ]),
  ];
  if (names.length > MAX_COLUMNS)
    throw new Error(`Use up to ${MAX_COLUMNS} input columns per sheet.`);
  if (existing.some((column) => names.includes(column.name)))
    throw new Error("Input names must differ from computed column names.");
  await db.update(sheets).set({ inputNames: names }).where(eq(sheets.id, id));
}

export async function appendRows(
  db: AppDatabase,
  id: string,
  values: JsonObject[],
  attempt: string,
) {
  await lock(db);
  const pending = values.map((input, index) => ({
    input,
    id: stableHash([id, attempt, index]),
  }));
  const ids = pending.map(({ id }) => id);
  if (!ids.length) return ids;
  const existing = await sheetRows(db, id, ids);
  if (existing.length === ids.length) return ids;
  const current = await sheetRowCount(db, id);
  if (current + ids.length > MAX_SHEET_ROWS)
    throw new Error(`A sheet holds up to ${MAX_SHEET_ROWS} rows.`);
  await updateInputNames(db, id, values);
  const [last] = await db
    .select({ position: sql<number>`coalesce(max(${rows.position}), -1)::int` })
    .from(rows)
    .where(eq(rows.sheetId, id));
  const start = (last?.position ?? -1) + 1;
  await db
    .insert(rows)
    .values(
      pending.map((row, i) => ({ ...row, sheetId: id, position: start + i })),
    )
    .onConflictDoNothing({ target: rows.id });
  return ids;
}

export function validateColumn(column: Column) {
  const config = readColumn(column);
  if (config.runIf) compileFormula(config.runIf);
  if (config.kind === "formula" && !config.field) compileFormula(config.expr);
  estimateColumns([column], 1);
  return config.kind === "enrich" ? config.preset : null;
}

export async function addColumn(
  db: AppDatabase,
  sheetId: string,
  draft: Pick<Column, "name" | "config" | "kind">,
  id: string = randomUUID(),
) {
  const sheet = await getSheet(db, sheetId);
  const existing = await sheetColumns(db, sheetId);
  const prior = existing.find((column) => column.id === id);
  if (prior) return prior;
  if (existing.length >= MAX_COLUMNS)
    throw new Error(`Use up to ${MAX_COLUMNS} computed columns per sheet.`);
  if (
    sheet.inputNames.includes(draft.name) ||
    existing.some(({ name }) => name === draft.name)
  )
    throw new Error("Choose a unique column name.");
  const column = {
    ...draft,
    id,
    sheetId,
    position: (existing.at(-1)?.position ?? -1) + 1,
    autoUpdate: false,
    presetId: null,
  } satisfies Column;
  const presetId = validateColumn(column);
  if (draft.kind === "formula") {
    const config = readColumn(column);
    if (
      config.kind === "formula" &&
      config.field &&
      !existing.some((entry) => entry.id === config.field?.columnId)
    )
      throw new Error("Choose a source column on this sheet.");
  }
  dependencyOrder([...existing, column], [id]);
  await db.insert(columns).values({ ...column, presetId });
  return { ...column, presetId };
}

export async function editColumn(
  db: AppDatabase,
  sheetId: string,
  id: string,
  draft: Pick<Column, "name" | "config" | "kind">,
) {
  await assertIdle(db);
  const sheet = await getSheet(db, sheetId);
  const existing = await sheetColumns(db, sheetId);
  const prior = existing.find((column) => column.id === id);
  if (!prior) throw new Error("Column not found.");
  if (
    sheet.inputNames.includes(draft.name) ||
    existing.some(
      ({ id: current, name }) => current !== id && name === draft.name,
    )
  )
    throw new Error("Choose a unique column name.");
  // Changing execution config revokes the earlier authorization for auto-update.
  const sameConfig =
    draft.kind === prior.kind &&
    stableHash(draft.config) === stableHash(prior.config);
  const proposed = {
    ...prior,
    ...draft,
    autoUpdate: sameConfig && prior.autoUpdate,
  };
  const presetId = validateColumn(proposed);
  const names = existing.map((column) => column.name);
  const revised = existing.map((column) =>
    column.id === id
      ? { ...proposed, presetId }
      : {
          ...column,
          config: jsonObjectAfterRename(
            column.config,
            prior.name,
            draft.name,
            names,
          ),
        },
  );
  dependencyOrder(
    revised,
    revised.map(({ id }) => id),
  );
  for (const column of revised) {
    if (
      column.id === id ||
      stableHash(column.config) !==
        stableHash(existing.find((old) => old.id === column.id)?.config ?? {})
    )
      await db.update(columns).set(column).where(eq(columns.id, column.id));
  }
  return { ...proposed, presetId };
}

function jsonObjectAfterRename(
  config: JsonObject,
  oldName: string,
  newName: string,
  names: string[],
): JsonObject {
  if (oldName === newName) return config;
  return Object.fromEntries(
    Object.entries(config).map(([key, value]) => [
      key,
      renameTokens(value, oldName, newName, names),
    ]),
  );
}
