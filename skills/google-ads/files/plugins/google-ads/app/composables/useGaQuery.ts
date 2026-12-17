import { useQuery } from "#imports";
import type { MaybeRefOrGetter } from "vue";
import { z } from "zod";
import { classifications, kinds, matchType } from "../../domain-shared";
import { roles, settings } from "../../settings-shared";
import { steps } from "../../setup-shared";

const campaign = z.enum([...roles, "other"]);
const metrics = z.object({
  spend: z.number(),
  conversions: z.number(),
  impressions: z.number(),
  clicks: z.number(),
  cpa: z.number().nullable(),
});
const target = z.object({ campaignId: z.string(), campaign: z.string() });
const group = target.extend({ adGroupId: z.string(), adGroup: z.string() });
const budget = target.extend({ budgetId: z.string(), nextDaily: z.number() });
const change = z.discriminatedUnion("kind", [
  target.extend({
    kind: z.literal("negative"),
    term: z.string(),
    matchType,
    adGroupId: z.string().optional(),
    adGroup: z.string().optional(),
  }),
  target.extend({
    kind: z.literal("promote"),
    term: z.string(),
    matchType: z.literal("EXACT"),
    adGroup: z.string(),
    testingCampaign: z.string(),
  }),
  group.extend({ kind: z.literal("seed"), term: z.string(), matchType }),
  group.extend({ kind: z.literal("pause") }),
  budget.extend({ kind: z.literal("budget"), counter: budget }),
]);
const estimate = z.object({ label: z.string().min(1) });

export const gaSetupResult = z.object({
  step: z.enum(steps),
  config: settings,
});
const schemas = {
  setup: gaSetupResult,
  overview: z.object({
    scoreboard: z.array(
      metrics.extend({
        campaignId: z.string(),
        name: z.string(),
        campaign,
      }),
    ),
    trend: z.array(
      z.object({
        day: z.string(),
        spend: z.number(),
        conversions: z.number(),
      }),
    ),
    health: z.array(
      z.object({
        campaignId: z.string(),
        name: z.string(),
        recent: z.number(),
        baseline: z.number(),
        status: z.enum(["healthy", "watch", "no data"]),
      }),
    ),
    lagHours: z.number().nullable(),
    start: z.string().nullable(),
    end: z.string().nullable(),
  }),
  "search-terms": z.object({
    rows: z.array(
      metrics.extend({
        term: z.string(),
        campaign,
        campaignId: z.string(),
        adGroupId: z.string().nullable(),
        classification: z.enum(classifications),
      }),
    ),
    hasMore: z.boolean(),
  }),
  proposals: z.array(
    z.object({
      id: z.string(),
      kind: z.enum(kinds),
      change,
      reason: z.string(),
      evidence: z.object({
        spend: z.number().optional(),
        conversions: z.number().optional(),
        lookbackDays: z.number().optional(),
        scope: z.literal("campaign").optional(),
        classification: z.enum(classifications).optional(),
        note: z.string().optional(),
      }),
      status: z.enum([
        "proposed",
        "approved",
        "rejected",
        "applied",
        "failed",
        "blocked-by-guard",
      ]),
      guard: z.string().nullable(),
    }),
  ),
  reviews: z.array(
    z.object({
      id: z.string(),
      summary: z.string(),
      start: z.string().nullable(),
      end: z.string().nullable(),
      createdAt: z.string(),
    }),
  ),
  mutations: z.array(
    z.object({
      id: z.string(),
      kind: z.enum(kinds),
      status: z.enum(["applied", "failed"]),
      request: z.json(),
      response: z.json(),
      createdAt: z.string(),
    }),
  ),
  usage: z.array(
    z.object({
      id: z.string(),
      tool: z.string(),
      billedMicros: z.number().nullable(),
      estimated: z.boolean(),
      status: z.enum(["reserved", "completed", "failed"]),
      createdAt: z.string(),
    }),
  ),
  keywords: z.array(
    z.object({
      term: z.string(),
      campaign: z.string(),
      matchType: z.string(),
      negative: z.boolean(),
    }),
  ),
  sources: z.array(
    z.object({
      schema: z.string(),
      ready: z.boolean(),
      missing: z.array(z.string()),
    }),
  ),
  "review-estimate": estimate,
  "keyword-estimate": estimate,
};

type Route = keyof typeof schemas;
export type GaResult<K extends Route> = z.output<(typeof schemas)[K]>;
const querySchemas: { [K in Route]: z.ZodType<GaResult<K>> } = schemas;
type Json = z.output<ReturnType<typeof z.json>>;

export function useGaQuery<K extends Route>(
  name: K,
  input: MaybeRefOrGetter<Json> = {},
) {
  return useQuery(`google-ads/queries/${name}`, input, querySchemas[name], {
    awaitInitial: false,
  });
}
