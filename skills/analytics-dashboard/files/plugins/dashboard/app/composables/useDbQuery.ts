import { useQuery } from "#imports";
import type { MaybeRefOrGetter } from "vue";
import { z } from "zod";
import { boardInput, column, id, identifier } from "../../inputs";
import { setupResult } from "../../setup";

const day = z.iso.date();
const number = z.number();
const group = z.object({ label: z.string(), value: number });
const dayValue = z.object({ day, value: number });
const freshness = {
  asOf: z.iso.datetime().optional(),
  stale: z.boolean().optional(),
};
const window = z.object({
  config: boardInput,
  start: day,
  end: day,
  ...freshness,
});
const board = z.discriminatedUnion("status", [
  z.object({ status: z.literal("missing") }),
  window.extend({
    status: z.literal(["empty", "unavailable", "syncing", "invalid"]),
  }),
  window.extend({
    status: z.literal("ready"),
    daily: z.array(dayValue).min(1),
    total: number,
    previous: number,
    delta: number.nullable(),
    series: z.object({
      sparkline: z.array(number),
      weekday: z.array(group),
      calendar: z.array(
        z.object({
          label: z.string(),
          cells: z.array(
            dayValue.extend({
              value: number.nullable(),
              inRange: z.boolean(),
              missing: z.boolean(),
            }),
          ),
        }),
      ),
      distribution: z.array(
        z.object({ start: number, end: number, count: number }),
      ),
      donut: z.array(group).nullable(),
    }),
    groups: z.array(group),
    matrix: z.array(group.extend({ week: day })),
    hourly: z.array(z.object({ weekday: number, hour: number, value: number })),
  }),
]);

const schemas = {
  board,
  boards: z.array(
    z.object({
      id,
      position: z.number(),
      config: boardInput,
    }),
  ),
  columns: z.object({
    status: z.literal(["ready", "unavailable", "syncing"]),
    columns: z.array(column),
    ...freshness,
  }),
  setup: setupResult,
  sources: z.object({
    status: z.literal(["ready", "unavailable"]),
    domain: z.string().nullable().default(null),
    ...freshness,
    sources: z.array(
      z.object({
        schema: identifier,
        tables: z.array(identifier),
        matchesDomain: z.boolean().default(false),
      }),
    ),
  }),
};

type Results = { [K in keyof typeof schemas]: z.output<(typeof schemas)[K]> };
const resultSchemas: { [K in keyof Results]: z.ZodType<Results[K]> } = schemas;
type Route = keyof Results;
export type DbResult<K extends Route> = Results[K];
export type DbJson = z.output<ReturnType<typeof z.json>>;

export function useDbQuery<K extends Route>(
  name: K,
  input: MaybeRefOrGetter<DbJson | undefined> = {},
  options?: { ssr: false },
) {
  return useQuery<DbResult<K>>(
    `dashboard/queries/${name}`,
    input,
    resultSchemas[name],
    {
      awaitInitial: false,
      ...options,
    },
  );
}
