import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgSchema,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import type { BoardConfig, Column } from "./inputs.js";
import type { BoardData } from "./series.js";
import type { Setup } from "./setup.js";

export const dashboard = pgSchema("dashboard");

export const boards = dashboard.table("boards", {
  id: text().primaryKey(),
  title: text().notNull(),
  schema: text("source_schema").notNull(),
  table: text("source_table").notNull(),
  dateColumn: text("date_column").notNull(),
  measure: jsonb().$type<BoardConfig["measure"]>().notNull(),
  groupBy: text("group_by"),
  filters: jsonb().$type<BoardConfig["filters"]>().notNull(),
  defaultRange: integer("default_range").notNull(),
  position: integer().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" })
    .defaultNow()
    .notNull(),
});

export const setup = dashboard.table("setup", {
  id: text().primaryKey(),
  state: jsonb().$type<Setup>().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" })
    .defaultNow()
    .notNull(),
});

export const toolCalls = dashboard.table("tool_calls", {
  runId: text("run_id").primaryKey(),
  attempt: text().notNull(),
  toolRunId: text("tool_run_id"),
  status: text({ enum: ["reserved", "completed", "failed"] })
    .notNull()
    .default("completed"),
  model: text().notNull(),
  billedMicros: bigint("billed_micros", { mode: "number" }).notNull(),
  estimated: boolean().notNull(),
  calledAt: timestamp("called_at", { withTimezone: true, mode: "string" })
    .defaultNow()
    .notNull(),
});

const asOf = () =>
  timestamp("as_of", { withTimezone: true, mode: "string" }).notNull();

export const boardSnapshots = dashboard.table(
  "board_snapshots",
  {
    boardKey: text("board_key").notNull(),
    fingerprint: text().notNull(),
    start: text("window_start").notNull(),
    end: text("window_end").notNull(),
    data: jsonb().$type<BoardData>().notNull(),
    asOf: asOf(),
    boardId: text("board_id").references(() => boards.id, {
      onDelete: "cascade",
    }),
  },
  (table) => [
    primaryKey({
      columns: [table.boardKey, table.fingerprint, table.start, table.end],
    }),
    index("board_snapshots_recent_idx").on(table.boardKey, table.asOf.desc()),
    index("board_snapshots_board_id_idx").on(table.boardId),
  ],
);

export type SourceList = { schema: string; tables: string[] }[];
export type SourceEstimate = { label: string; fingerprint: string };

export const sourceCatalog = dashboard.table("source_catalog", {
  key: text().primaryKey(),
  sources: jsonb().$type<SourceList>(),
  estimate: jsonb().$type<SourceEstimate>(),
  asOf: asOf(),
});

export const sourceColumns = dashboard.table(
  "source_columns",
  {
    schema: text("source_schema").notNull(),
    table: text("source_table").notNull(),
    columns: jsonb().$type<Column[]>().notNull(),
    asOf: asOf(),
  },
  (table) => [primaryKey({ columns: [table.schema, table.table] })],
);

export const refreshClaims = dashboard.table("refresh_claims", {
  key: text().primaryKey(),
  runId: text("run_id").notNull(),
  startedAt: timestamp("started_at", { withTimezone: true, mode: "string" })
    .defaultNow()
    .notNull(),
});

export const warehouseSyncEvents = dashboard.table(
  "warehouse_sync_events",
  {
    sourceId: text("source_id").notNull(),
    syncedAt: timestamp("synced_at", { withTimezone: true, mode: "string" }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.sourceId, table.syncedAt] })],
);
