import { useQuery } from "#imports";
import type { MaybeRefOrGetter } from "vue";
import { z } from "zod";
import {
  cellStatus,
  columnKind,
  jsonObject,
  sheetKind,
  type Json,
} from "../../model-shared";
import { setupStep } from "../../setup-shared";

const sheetSummary = z.object({
  id: z.string(),
  name: z.string(),
  kind: sheetKind,
  rowCount: z.number().int().nonnegative(),
});
const gridCell = z.object({ status: cellStatus, value: z.string() });
const providerInput = z.object({
  key: z.string(),
  label: z.string(),
  required: z.boolean().optional(),
  default: z.string().optional(),
});
const provider = z.object({
  id: z.string(),
  name: z.string(),
  desc: z.string(),
  tool: z.string(),
  rate: z.number(),
});

const results = {
  cell: gridCell
    .extend({ result: z.json(), error: z.string().nullable() })
    .nullable(),
  presets: z.object({
    presets: z.array(
      provider.extend({
        category: z.string(),
        kind: z.string().optional(),
        pick: z.array(z.string()),
        outputs: z.array(z.object({ name: z.string(), path: z.string() })),
        local: z.boolean().optional(),
        inputs: z.array(providerInput.extend({ match: z.array(z.string()) })),
      }),
    ),
    sources: z.array(
      provider.extend({
        rateUnit: z.string(),
        columns: z.record(z.string(), z.string()),
        inputs: z.array(providerInput),
      }),
    ),
    suggestions: z.array(z.object({ name: z.string(), cost: z.string() })),
  }),
  setup: z.object({
    step: setupStep,
    settings: z.object({
      dailyCreditLimit: z.number(),
      confirmAbove: z.number(),
    }),
  }),
  sheet: z.object({
    sheet: sheetSummary,
    inputNames: z.array(z.string()),
    columns: z.array(
      z.object({
        id: z.string(),
        sheetId: z.string(),
        name: z.string(),
        position: z.number(),
        kind: columnKind,
        config: jsonObject,
        presetId: z.string().nullable(),
        autoUpdate: z.boolean(),
      }),
    ),
    rows: z.array(
      z.object({
        id: z.string(),
        sheetId: z.string(),
        position: z.number(),
        input: jsonObject,
        cells: z.record(z.string(), gridCell),
      }),
    ),
    hasMore: z.boolean(),
  }),
  sheets: z.array(sheetSummary),
  usage: z.object({
    credits: z.number(),
    estimatedCredits: z.number(),
    dailyCreditLimit: z.number(),
    unpricedCalls: z.number().int().nonnegative(),
  }),
};

type Route = keyof typeof results;
export type EnResult<K extends Route> = z.output<(typeof results)[K]>;
const schemas: { [K in Route]: z.ZodType<EnResult<K>> } = results;

export function useEnQuery<K extends Route>(
  name: K,
  input: MaybeRefOrGetter<Json> = {},
) {
  return useQuery(`enrichment/queries/${name}`, input, schemas[name], {
    awaitInitial: false,
  });
}
