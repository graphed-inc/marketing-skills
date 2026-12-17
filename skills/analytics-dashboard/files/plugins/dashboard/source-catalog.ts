import type { AppDatabase, QueryTools } from "@graphed/cloud-sdk";
import { and, eq } from "drizzle-orm";
import { formatCreditEstimate } from "./ai-cost.js";
import type { Catalog, SourceTarget } from "./inputs.js";
import { freshness, lockProjection, needsProjection } from "./projections.js";
import { suggestionEstimate, suggestionFingerprint } from "./suggestions.js";
import { sourceCatalog, sourceColumns } from "./tables.js";
import {
  discoverCatalog,
  discoverColumns,
  discoverSources,
} from "./warehouse.js";

const catalogMaxAge = 24 * 60 * 60 * 1000;
type Context = { db: AppDatabase; tools: Pick<QueryTools, "warehouse"> };
type Refresh = { asOf?: string; newerThan?: string };
const sourcesKey = "sources";
const estimateKey = (schema: string) => `estimate:${schema}`;

async function project<Row extends { asOf: string }>(
  db: AppDatabase,
  lock: string,
  read: () => PromiseLike<Row | undefined>,
  write: (asOf: string) => Promise<Row>,
  refresh?: Refresh,
) {
  let row = await read();
  if (!row || needsProjection(row, refresh)) {
    await lockProjection(db, lock);
    row = await read();
    if (!row || needsProjection(row, refresh))
      row = await write(new Date().toISOString());
  }
  return { ...row, ...freshness(row.asOf, catalogMaxAge) };
}

export async function readStoredSources(db: AppDatabase) {
  const [row] = await db
    .select({ sources: sourceCatalog.sources, asOf: sourceCatalog.asOf })
    .from(sourceCatalog)
    .where(eq(sourceCatalog.key, sourcesKey))
    .limit(1);
  return row;
}

export function sourceProjectionKey(target: SourceTarget) {
  switch (target.kind) {
    case "sources":
      return "dashboard.source_catalog:sources";
    case "columns":
      return `dashboard.source_columns:${JSON.stringify([target.schema, target.table])}`;
    case "estimate":
      return `dashboard.source_catalog:${estimateKey(target.schema)}`;
  }
}

export function readSources({ db, tools }: Context, refresh?: Refresh) {
  return project(
    db,
    sourceProjectionKey({ kind: "sources" }),
    () => readStoredSources(db),
    async (asOf) => {
      const sources = await discoverSources(tools.warehouse);
      await db
        .insert(sourceCatalog)
        .values({ key: sourcesKey, sources, asOf })
        .onConflictDoUpdate({
          target: sourceCatalog.key,
          set: { sources, asOf },
        });
      return { sources, asOf };
    },
    refresh,
  );
}

export function readColumns(
  { schema, table }: { schema: string; table: string },
  { db, tools }: Context,
  refresh?: Refresh,
) {
  return project(
    db,
    sourceProjectionKey({ kind: "columns", schema, table }),
    async () => {
      const [row] = await db
        .select()
        .from(sourceColumns)
        .where(
          and(eq(sourceColumns.schema, schema), eq(sourceColumns.table, table)),
        )
        .limit(1);
      return row;
    },
    async (asOf) => {
      const columns = await discoverColumns(tools.warehouse, schema, table);
      await db
        .insert(sourceColumns)
        .values({ schema, table, columns, asOf })
        .onConflictDoUpdate({
          target: [sourceColumns.schema, sourceColumns.table],
          set: { columns, asOf },
        });
      return { schema, table, columns, asOf };
    },
    refresh,
  );
}

function writeEstimate(
  db: AppDatabase,
  schema: string,
  catalog: Catalog,
  asOf: string,
) {
  const estimate = catalog.length
    ? {
        label: formatCreditEstimate(suggestionEstimate(catalog)),
        fingerprint: suggestionFingerprint(catalog),
      }
    : null;
  return db
    .insert(sourceCatalog)
    .values({ key: estimateKey(schema), estimate, asOf })
    .onConflictDoUpdate({ target: sourceCatalog.key, set: { estimate, asOf } })
    .then(() => ({ estimate, asOf }));
}

export async function refreshApprovedEstimate(
  schema: string,
  { db, tools }: Context,
) {
  await lockProjection(db, sourceProjectionKey({ kind: "estimate", schema }));
  const catalog = await discoverCatalog(tools.warehouse, schema);
  const { estimate } = await writeEstimate(
    db,
    schema,
    catalog,
    new Date().toISOString(),
  );
  return { catalog, fingerprint: estimate?.fingerprint ?? null };
}

export function readEstimate(
  schema: string,
  { db, tools }: Context,
  refresh?: Refresh,
) {
  return project(
    db,
    sourceProjectionKey({ kind: "estimate", schema }),
    async () => {
      const [row] = await db
        .select({ estimate: sourceCatalog.estimate, asOf: sourceCatalog.asOf })
        .from(sourceCatalog)
        .where(eq(sourceCatalog.key, estimateKey(schema)))
        .limit(1);
      return row;
    },
    async (asOf) =>
      writeEstimate(
        db,
        schema,
        await discoverCatalog(tools.warehouse, schema),
        asOf,
      ),
    refresh,
  );
}

export async function refreshCatalog(
  target: SourceTarget,
  context: Context,
  refresh: Refresh,
) {
  switch (target.kind) {
    case "sources":
      await readSources(context, refresh);
      break;
    case "columns":
      await readColumns(target, context, refresh);
      break;
    case "estimate":
      await readEstimate(target.schema, context, refresh);
      break;
  }
}
