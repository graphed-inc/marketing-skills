import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { classifyTerms } from "./classify";
import { AdsApiError } from "./client";
import { cachedHealth, type AgentRunContext } from "./context";
import { listKeywords } from "./keywords";
import { getScoreboard } from "./scoreboard";
import { listSearchTerms } from "./search-terms";
import { adGroupWriteOffVerdict, adPauseVerdict, getAdTests } from "./adtests";
import { fallbackQualifies, getTermSignals } from "./signals";
import { memoryGet, memorySet } from "./store";
import { runWriteTool } from "./write-contract";
import {
  addNegative,
  pauseAd,
  pauseAdGroup,
  promoteSearchTerm,
  rebalanceBudgets,
  removeNegative,
} from "./writes";

const campaignRoleSchema = z.enum(["testing", "winners", "brand"]);
const writeCampaignSchema = z.enum(["testing", "winners"]);

export function createAdsTools(ctx: AgentRunContext) {
  return {
    memory_get: createTool({
      id: "memory_get",
      description:
        "Read standing notes for this client. Omit keys to load every note.",
      inputSchema: z.object({
        keys: z
          .array(z.string())
          .optional()
          .describe("Note keys. Omit for all keys."),
      }),
      outputSchema: z.object({
        items: z.array(
          z.object({
            key: z.string(),
            value: z.string(),
            updatedAt: z.string(),
          }),
        ),
      }),
      execute: async (input) => ({
        items: await memoryGet(ctx.client.client_key, input.keys),
      }),
    }),

    memory_set: createTool({
      id: "memory_set",
      description:
        "Replace one standing note. Rewrite the whole value; do not append.",
      inputSchema: z.object({
        key: z.string().describe("Note key, e.g. baselines or watch_items"),
        value: z.string().describe("Full replacement text"),
      }),
      outputSchema: z.object({
        ok: z.literal(true),
        key: z.string(),
        updatedAt: z.string(),
      }),
      execute: async (input) => {
        const saved = await memorySet(
          ctx.client.client_key,
          input.key,
          input.value,
        );
        return { ok: true as const, ...saved };
      },
    }),

    get_scoreboard: createTool({
      id: "get_scoreboard",
      description:
        "Warehouse KPI scoreboard. Does not call the Ads API. Use windows [7, 30] first.",
      inputSchema: z.object({
        windows: z
          .array(z.number().int().positive())
          .min(1)
          .describe("Lookback windows in days"),
        groupBy: z.enum(["campaign", "ad_group"]),
      }),
      execute: async (input) => {
        const board = await getScoreboard(
          ctx.client,
          input.windows,
          input.groupBy,
        );
        if (
          typeof board.warehouseLagHours === "number" &&
          Number.isFinite(board.warehouseLagHours)
        ) {
          ctx.warehouseLagHours = board.warehouseLagHours;
          ctx.warehouseLagChecked = true;
        }
        return {
          generatedAt: board.generatedAt,
          asOfDate: board.asOfDate,
          warehouseLagHours: board.warehouseLagHours,
          rows: board.rows.map((row) => ({
            ...row,
            dailyBudget: null,
            pacingPct: null,
          })),
        };
      },
    }),

    list_search_terms: createTool({
      id: "list_search_terms",
      description:
        "Warehouse search-term hunt. Use this to find waste and converters.",
      inputSchema: z.object({
        campaign: campaignRoleSchema,
        lookbackDays: z.union([z.literal(7), z.literal(30), z.literal(90)]),
        sort: z.enum(["spend", "conversions", "cpa"]),
        conversions: z.enum(["any", "converters", "zero"]).optional(),
        minSpend: z.number().optional(),
        limit: z.number().int().min(1).max(100).optional(),
      }),
      execute: async (input) => ({
        terms: await listSearchTerms(ctx.client, input),
      }),
    }),

    list_keywords: createTool({
      id: "list_keywords",
      description:
        "Positives and negatives. Ad-group rows come from the warehouse; campaign negatives fall back to Ads search when that history table is missing. Brand is refused.",
      inputSchema: z.object({
        campaign: writeCampaignSchema,
        kind: z.enum(["positives", "negatives", "both"]),
      }),
      execute: async (input) => {
        try {
          return await listKeywords(
            ctx.client,
            input.campaign,
            input.kind,
            ctx.ads,
          );
        } catch (error) {
          if (error instanceof AdsApiError && error.code === "api_budget") {
            return {
              positives: [],
              negatives: [],
              truncated: true,
              error: "api_budget",
            };
          }
          throw error;
        }
      },
    }),

    get_conversion_signals: createTool({
      id: "get_conversion_signals",
      description:
        "Testers search terms with conversions split BY ACTION from the Ads API: primary = Testers' goal actions, offline = the account goal actions (the Winners bar, e.g. CRM uploads; lags days), fallback = the configured fallback action only when it is not already a goal action. Plus Testers averages. Read-only. Use to see which converters also produced offline (CRM) conversions.",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(60).optional(),
      }),
      execute: async (input) => {
        if (!ctx.ads) return { available: false, reason: "ads_credentials_missing" };
        try {
          const snap = await getTermSignals(ctx.ads, ctx.client, "testing");
          if (!snap) return { available: false, reason: "campaigns_not_configured" };
          const withSignal = snap.terms.filter((t) => t.primary > 0 || t.fallback > 0 || t.offline > 0);
          return {
            available: true,
            lookbackDays: snap.lookbackDays,
            primaryAction: snap.primaryAction,
            fallbackAction: snap.fallbackAction,
            totals: snap.totals,
            primaryThin: snap.primaryThin,
            avgCostPerFallback: snap.avgCostPerFallback,
            avgFallbackRate: snap.avgFallbackRate,
            terms: withSignal.slice(0, input.limit ?? 30),
            fallbackCandidates: withSignal
              .map((t) => ({ term: t.term, ...fallbackQualifies(ctx.client, snap, t.term) }))
              .filter((r) => r.ok)
              .map((r) => ({ term: r.term, reason: r.reason })),
          };
        } catch (error) {
          if (error instanceof AdsApiError && error.code === "api_budget") {
            return { available: false, reason: "api_budget" };
          }
          throw error;
        }
      },
    }),

    get_serving_health: createTool({
      id: "get_serving_health",
      description:
        "Recent vs baseline impressions for Testing and Winners. Cached for the rest of the run.",
      inputSchema: z.object({}),
      execute: async () => cachedHealth(ctx),
    }),

    add_negative: createTool({
      id: "add_negative",
      description:
        "Add a negative keyword. Testing must be campaign scope. Winners must be ad-group EXACT and must not block that group's target.",
      inputSchema: z.object({
        campaign: writeCampaignSchema,
        scope: z.enum(["campaign", "ad_group"]),
        adGroupId: z.string().optional(),
        term: z.string(),
        matchType: z.enum(["EXACT", "PHRASE"]),
        reason: z.string(),
      }),
      execute: async (input) =>
        runWriteTool(
          ctx,
          {
            tool: "add_negative",
            payload: input,
            reason: input.reason,
            campaign: input.campaign,
          },
          (ads) =>
            addNegative(ads, ctx.client, {
              campaign: input.campaign,
              scope: input.scope,
              adGroupId: input.adGroupId,
              term: input.term,
              matchType: input.matchType,
              dryRun: ctx.dryRun,
            }),
        ),
    }),

    remove_negative: createTool({
      id: "remove_negative",
      description:
        "Remove a live negative by resource name. Not safeguard-gated — this is the undo path.",
      inputSchema: z.object({
        campaign: writeCampaignSchema,
        resourceName: z.string(),
        reason: z.string(),
      }),
      execute: async (input) =>
        runWriteTool(
          ctx,
          {
            tool: "remove_negative",
            payload: input,
            reason: input.reason,
            campaign: input.campaign,
            skipSafeguard: true,
          },
          (ads) =>
            removeNegative(ads, ctx.client, {
              campaign: input.campaign,
              resourceName: input.resourceName,
              dryRun: ctx.dryRun,
            }),
        ),
    }),

    promote_search_term: createTool({
      id: "promote_search_term",
      description:
        "Promote a Testing converter into Winners (exact keyword + RSA) and add a Testing EXACT negative. Refuses own-brand and competitor-brand terms (LLM judge plus config / blocked_terms lists). Blocked when LOOP_OWNS_PROMOTIONS is true.",
      inputSchema: z.object({
        term: z.string(),
        reason: z.string(),
      }),
      execute: async (input) =>
        runWriteTool(
          ctx,
          {
            tool: "promote_search_term",
            payload: input,
            reason: input.reason,
            campaign: "winners",
          },
          (ads) =>
            promoteSearchTerm(ads, ctx.client, {
              term: input.term,
              dryRun: ctx.dryRun,
            }),
        ),
    }),

    get_ad_tests: createTool({
      id: "get_ad_tests",
      description:
        "Ad / landing-page variant results per ad group (Ads API): each ad's page, first headline, spend, clicks, conversions, PLG signups, plus whether each ad can be paused and whether a Testers ad group qualifies for a write-off. Read-only.",
      inputSchema: z.object({ campaign: writeCampaignSchema }),
      execute: async (input) => {
        if (!ctx.ads) return { available: false, reason: "ads_credentials_missing" };
        try {
          const groups = await getAdTests(ctx.ads, ctx.client, input.campaign);
          const enabled = groups.filter((g) => g.status === "ENABLED").length;
          return {
            available: true,
            lookbackDays: ctx.client.ad_tests.lookback_days,
            groups: groups.map((g) => ({
              adGroupId: g.adGroupId,
              adGroupName: g.adGroupName,
              status: g.status,
              totals: g.totals,
              writeOff: input.campaign === "testing" ? adGroupWriteOffVerdict(ctx.client, g, enabled) : null,
              ads: g.ads.map((a) => ({
                adId: a.adId,
                status: a.status,
                page: a.finalUrl,
                headline1: a.headline1,
                impressions: a.impressions,
                clicks: a.clicks,
                cost: Math.round(a.cost),
                conversions: a.conversions,
                plgSignups: a.fallback,
                pause: adPauseVerdict(ctx.client, g, a.adId),
              })),
            })),
          };
        } catch (error) {
          if (error instanceof AdsApiError && error.code === "api_budget") {
            return { available: false, reason: "api_budget" };
          }
          throw error;
        }
      },
    }),

    pause_ad: createTool({
      id: "pause_ad",
      description:
        "Pause a losing ad / landing-page variant in Testing or Winners. Evidence-gated (see get_ad_tests pause verdicts); never the last enabled ad in its group.",
      inputSchema: z.object({
        campaign: writeCampaignSchema,
        adGroupId: z.string(),
        adId: z.string(),
        reason: z.string(),
      }),
      execute: async (input) =>
        runWriteTool(
          ctx,
          { tool: "pause_ad", payload: input, reason: input.reason, campaign: input.campaign },
          (ads) =>
            pauseAd(ads, ctx.client, {
              campaign: input.campaign,
              adGroupId: input.adGroupId,
              adId: input.adId,
              dryRun: ctx.dryRun,
            }),
        ),
    }),

    pause_ad_group: createTool({
      id: "pause_ad_group",
      description:
        "Pause an ad group. Winners: demote a group per the Winners guardrails, never the last enabled group. Testing: write off a theme ONLY when get_ad_tests says writeOff.ok (real spend, 0 conversions, 0 PLG). The ad group must belong to the named campaign.",
      inputSchema: z.object({
        campaign: writeCampaignSchema,
        adGroupId: z.string(),
        reason: z.string(),
      }),
      execute: async (input) =>
        runWriteTool(
          ctx,
          {
            tool: "pause_ad_group",
            payload: input,
            reason: input.reason,
            campaign: input.campaign,
          },
          (ads) =>
            pauseAdGroup(ads, ctx.client, {
              adGroupId: input.adGroupId,
              campaign: input.campaign,
              dryRun: ctx.dryRun,
            }),
        ),
    }),

    rebalance_budgets: createTool({
      id: "rebalance_budgets",
      description:
        "Set Testing and Winners daily budgets in dollars. Cuts apply immediately. Any INCREASE (to either campaign) is not applied: it returns pendingApproval and waits for a human on the Changes tab — say so in the report, and do not re-propose the same increase while one is pending. Will not move a campaign more than max_daily_shift_pct.",
      inputSchema: z.object({
        testingDaily: z.number().nonnegative(),
        winnersDaily: z.number().nonnegative(),
        reason: z.string(),
      }),
      execute: async (input) =>
        runWriteTool(
          ctx,
          {
            tool: "rebalance_budgets",
            payload: input,
            reason: input.reason,
          },
          (ads) =>
            rebalanceBudgets(ads, ctx.client, {
              testingDaily: input.testingDaily,
              winnersDaily: input.winnersDaily,
              dryRun: ctx.dryRun,
            }),
        ),
    }),

    classify_terms: createTool({
      id: "classify_terms",
      description:
        "LLM intent check. Returns null if the classifier is down — do not guess, skip the decision.",
      inputSchema: z.object({
        terms: z.array(z.string()).max(80),
      }),
      execute: async (input) => ({
        verdicts: await classifyTerms(ctx.client, input.terms),
      }),
    }),
  };
}
