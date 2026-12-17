import { z } from "zod";

export type Json = string | number | boolean | null | Json[] | JsonObject;
export type JsonObject = { [key: string]: Json };
export const jsonObject = z.record(z.string(), z.json());
export const stringMap = z.record(z.string(), z.string().max(20_000));
export const sheetKind = z.enum(["people", "companies"]);
export const columnKind = z.enum([
  "formula",
  "enrich",
  "waterfall",
  "ai",
  "http",
]);
export const cellStatus = z.enum([
  "empty",
  "queued",
  "running",
  "done",
  "not-found",
  "error",
  "skipped-limit",
]);
export const MAX_IMPORT_ROWS = 500;
export const MAX_SHEET_ROWS = 5_000;
export const MAX_COLUMNS = 60;
export const PAGE_SIZE = 25;
export const RUN_CONCURRENCY = 1;

export type Column = {
  id: string;
  sheetId: string;
  name: string;
  position: number;
  kind: z.output<typeof columnKind>;
  config: JsonObject;
  presetId: string | null;
  autoUpdate: boolean;
};
export type Row = {
  id: string;
  sheetId: string;
  position: number;
  input: JsonObject;
};
export type Cell = {
  rowId: string;
  columnId: string;
  status: z.output<typeof cellStatus>;
  value: string;
  result: Json;
  billedMicros: number;
  runId: string;
  attemptKey: string;
  inputHash: string;
  error: string | null;
};
export type GridCell = Pick<Cell, "status" | "value">;
export type GridRow = Row & { cells: Record<string, GridCell> };

export function objectValue(value: Json | undefined): JsonObject | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value
    : undefined;
}
