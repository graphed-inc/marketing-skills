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
  uniqueIndex,
} from "drizzle-orm/pg-core";
import type { Cell, Column, Json, JsonObject } from "./model-shared.js";
import type { Settings } from "./settings-shared.js";
import type { SetupStep } from "./setup-shared.js";

export const enrichment = pgSchema("enrichment");

export const sheets = enrichment.table("sheets", {
  id: text().primaryKey(),
  name: text().notNull(),
  kind: text({ enum: ["people", "companies"] }).notNull(),
  inputNames: jsonb("input_names").$type<string[]>().notNull().default([]),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
    .notNull()
    .defaultNow(),
});

export const setup = enrichment.table("setup", {
  id: text().primaryKey(),
  step: text().$type<SetupStep>().notNull().default("source"),
  quoteSecret: text("quote_secret").notNull(),
  sheetId: text("sheet_id").references(() => sheets.id, {
    onDelete: "set null",
  }),
  columnIds: jsonb("column_ids").$type<string[]>().notNull().default([]),
  pending: jsonb().$type<JsonObject>(),
  activeRunId: text("active_run_id"),
  activeUntil: timestamp("active_until", {
    withTimezone: true,
    mode: "string",
  }),
  settings: jsonb().$type<Settings>(),
});

export const columns = enrichment.table(
  "columns",
  {
    id: text().primaryKey(),
    sheetId: text("sheet_id")
      .notNull()
      .references(() => sheets.id, { onDelete: "cascade" }),
    name: text().notNull(),
    position: integer().notNull(),
    kind: text().$type<Column["kind"]>().notNull(),
    config: jsonb().$type<JsonObject>().notNull(),
    presetId: text("preset_id"),
    autoUpdate: boolean("auto_update").notNull().default(false),
  },
  (table) => [
    uniqueIndex("columns_sheet_name").on(table.sheetId, table.name),
    uniqueIndex("columns_sheet_position").on(table.sheetId, table.position),
  ],
);

export const rows = enrichment.table(
  "rows",
  {
    id: text().primaryKey(),
    sheetId: text("sheet_id")
      .notNull()
      .references(() => sheets.id, { onDelete: "cascade" }),
    position: integer().notNull(),
    input: jsonb().$type<JsonObject>().notNull(),
  },
  (table) => [
    uniqueIndex("rows_sheet_position").on(table.sheetId, table.position),
  ],
);

export const cells = enrichment.table(
  "cells",
  {
    rowId: text("row_id")
      .notNull()
      .references(() => rows.id, { onDelete: "cascade" }),
    columnId: text("column_id")
      .notNull()
      .references(() => columns.id, { onDelete: "cascade" }),
    status: text().$type<Cell["status"]>().notNull(),
    value: text().notNull(),
    result: jsonb().$type<Json>(),
    billedMicros: bigint("billed_micros", { mode: "number" })
      .notNull()
      .default(0),
    runId: text("run_id").notNull(),
    attemptKey: text("attempt_key").notNull(),
    inputHash: text("input_hash").notNull(),
    error: text(),
  },
  (table) => [
    primaryKey({ columns: [table.rowId, table.columnId] }),
    index("cells_column_row").on(table.columnId, table.rowId),
  ],
);

export const toolCalls = enrichment.table(
  "tool_calls",
  {
    key: text("attempt_key").primaryKey(),
    runId: text("run_id").notNull(),
    tool: text().notNull(),
    status: text({ enum: ["reserved", "settled", "failed"] }).notNull(),
    estimatedMicros: bigint("estimated_micros", { mode: "number" }).notNull(),
    billedMicros: bigint("billed_micros", { mode: "number" }),
    estimated: boolean().notNull().default(false),
    toolRunId: text("tool_run_id"),
    result: jsonb().$type<Json>(),
    error: text(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("tool_calls_created_at").on(table.createdAt)],
);
