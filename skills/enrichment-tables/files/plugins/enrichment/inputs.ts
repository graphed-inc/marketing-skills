import type { PluginContext, QueryContext } from "@graphed/cloud-sdk";
import { z } from "zod";
import {
  columnKind,
  jsonObject,
  MAX_COLUMNS,
  MAX_IMPORT_ROWS,
  MAX_SHEET_ROWS,
  RUN_CONCURRENCY,
  stringMap,
} from "./model-shared.js";
import type { Settings, settings } from "./settings-shared.js";

export const key = z.string().trim().min(1).max(128);
export const name = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[^{}\r\n]+$/);
export const sheetRef = z.object({ sheetId: key });
export const columnRef = sheetRef.extend({ columnId: key });
export const rowRef = sheetRef.extend({ rowId: key });
export const rowIds = key.array().min(1).max(MAX_SHEET_ROWS);
export const inputValues = jsonObject.refine(
  (map) =>
    Object.keys(map).length <= MAX_COLUMNS &&
    Object.keys(map).every(
      (field) => name.safeParse(field).success && field.trim() === field,
    ) &&
    JSON.stringify(map).length <= 50_000,
  "Use valid input names and fewer than 50,000 characters per row.",
);
export const addRows = sheetRef.extend({
  rows: inputValues.array().min(1).max(MAX_IMPORT_ROWS),
});
export const updateRow = rowRef.extend({ input: inputValues });
export const importCsv = sheetRef.extend({
  csv: z.string().max(2_000_000),
  mapping: z.record(z.string().regex(/^\d+$/), z.union([name, z.literal("")])),
});
export const columnFields = z.object({
  name,
  kind: columnKind,
  config: jsonObject.refine(
    (value) => JSON.stringify(value).length <= 65_000,
    "Column configuration is too large.",
  ),
});
const columnRun = sheetRef.extend({
  kind: z.literal("column"),
  columnIds: key.array().min(1).max(MAX_COLUMNS),
  rowIds: rowIds.optional(),
  mode: z.enum(["all", "empty"]).default("empty"),
});
const search = sheetRef.extend({
  kind: z.literal("lead"),
  source: key,
  inputs: stringMap,
});
const auto = columnRef.extend({ kind: z.literal("auto") });
export const estimateInput = z.discriminatedUnion("kind", [
  columnRun,
  search,
  auto,
]);
const confirmation = {
  token: z.string().min(1).max(256),
  confirmed: z.boolean().default(false),
};
export const startRun = columnRun.extend(confirmation);
export const leadSearch = search.extend(confirmation);
export const setAuto = columnRef.extend({
  enabled: z.boolean(),
  token: confirmation.token.optional(),
  confirmed: confirmation.confirmed,
});
export const concurrency = {
  key: "enrichment:runs",
  limit: RUN_CONCURRENCY,
  onFull: "queue",
} as const;

export type EstimateInput = z.output<typeof estimateInput>;
export type WriteContext = PluginContext<typeof settings>;
export type ReadContext = QueryContext & { settings: Settings };
