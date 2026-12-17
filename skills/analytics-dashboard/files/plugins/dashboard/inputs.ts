import type { ActionContext, QueryContext } from "@graphed/cloud-sdk";
import { z } from "zod";

export const refreshLeaseMs = 5 * 60_000;

export const empty = z.object({});
export const identifier = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[^\u0000-\u001f\u007f]+$/u);
export const title = z.string().trim().min(1).max(120);
export const range = z.number().int().min(1).max(366);
export const tableInput = z.object({ schema: identifier, table: identifier });
export const id = z.string().min(1).max(100);
export const measure = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("count") }),
  z.strictObject({ kind: z.literal("sum"), column: identifier }),
]);
export const boardInput = tableInput
  .extend({
    title,
    dateColumn: identifier,
    measure,
    groupBy: identifier.optional(),
    filters: z
      .array(z.strictObject({ column: identifier, value: z.string().max(512) }))
      .max(8)
      .default([]),
    defaultRange: range.default(90),
  })
  .strict();

export const boardSelection = z.union([
  z
    .object({ id, start: z.string().optional(), end: z.string().optional() })
    .strict(),
  z
    .object({
      config: boardInput,
      start: z.string().optional(),
      end: z.string().optional(),
    })
    .strict(),
]);
export type BoardSelection = z.output<typeof boardSelection>;

export const sourceTarget = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("sources") }),
  tableInput.extend({ kind: z.literal("columns") }),
  z.object({ kind: z.literal("estimate"), schema: identifier }),
]);
export type SourceTarget = z.output<typeof sourceTarget>;

export const settings = z.object({
  defaultRange: range.default(90),
  suggestions: z.boolean().default(true),
  domain: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*$/)
    .max(253)
    .transform((domain) => domain.replace(/^www\./, ""))
    .optional(),
  domainSchemas: z.array(identifier).max(1000).optional(),
});
export type Settings = z.output<typeof settings>;
export type BoardConfig = z.output<typeof boardInput>;
export type ReadContext = QueryContext & { settings: Settings };
export type WriteContext = ActionContext & { settings: Settings };

export const column = z.object({
  name: identifier,
  type: z.string(),
  kind: z.enum([
    "date",
    "datetime",
    "identifier",
    "measure",
    "string",
    "other",
  ]),
});
export type Column = z.output<typeof column>;
export type Catalog = (z.output<typeof tableInput> & { columns: Column[] })[];
