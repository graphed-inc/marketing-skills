import { z } from "zod";
import { keepNameShaped, type DroppedNameList } from "./name-list";

const campaignIdsSchema = z.object({
  testing_campaign_id: z.string(),
  testing_campaign_name: z.string(),
  winners_campaign_id: z.string(),
  winners_campaign_name: z.string(),
  brand_protection_campaign_id: z.string(),
  brand_protection_campaign_name: z.string(),
});

// Not exported — parseClientConfig() is the only way in, so name lists
// are always shaped. ClientConfig is inferred from this below.
const clientConfigSchema = z.object({
  client_key: z.string().min(1),
  display_name: z.string().min(1),
  product_one_liner: z.string().min(1),
  google_ads: z.object({
    customer_id: z.string().min(1),
    login_customer_id: z.string().min(1),
  }),
  campaigns: campaignIdsSchema,
  thresholds: z.object({
    target_cpa: z.number(),
    min_conversions: z.number(),
    waste_min_spend: z.number(),
    lookback_days: z.number(),
    success_cpa_target: z.number(),
  }),
  winners_guardrails: z.object({
    target_cpa: z.number(),
    demote_min_spend: z.number(),
    demote_cpa_multiple: z.number(),
  }),
  budget: z.object({
    testing_share: z.number(),
    winners_share: z.number(),
    max_daily_shift_pct: z.number(),
    max_total_daily_budget: z.number(),
  }),
  agent: z.object({
    loop_owns_promotions: z.boolean(),
    max_writes_per_run: z.number(),
    max_api_operations_per_run: z.number(),
    // Set while a human has Testers paused by hand: the daily job records a
    // skipped session and makes no Ads/LLM calls. Remove to resume.
    paused: z.string().optional(),
    // The day Testers was last re-enabled. For baseline_days after it,
    // the 7d baseline still contains paused (zero) days, so starvation is
    // suppressed — a paused week is not a keyword-volume problem.
    resumed_on: z.string().optional(),
  }),
  safeguard: z.object({
    impressions_drop_pct: z.number(),
    pacing_floor_pct: z.number(),
    recent_days: z.number(),
    baseline_days: z.number(),
    min_baseline_impressions: z.number(),
    starvation_floor_daily_impressions: z.number().optional(),
  }),
  promotion: z.object({
    landing_page_url: z.string().url(),
    // RSA copy only — own-brand matching uses display_name + brand_terms.
    brand_headline: z.string(),
    descriptions: z.array(z.string()).min(2),
    headline_pool: z.array(z.string()).min(2),
    // refuse = do not bid (default). safe_copy = bid, but never put the
    // term in RSA headlines (Styleframe-style conquesting).
    competitor_policy: z.enum(["refuse", "safe_copy"]).default("refuse"),
    competitor_names: z.array(z.string()).default([]),
    brand_terms: z.array(z.string()).default([]),
  }),
  relevance: z.object({
    product_context: z.string().min(1),
    min_confidence: z.number(),
  }),
  metrics: z.object({
    googleAdsSchema: z.string(),
  }),
  // The daily Testers digest. `since` = the
  // day Testers was re-enabled (spend-checkpoint window); watch_campaigns =
  // neighbours checked for signs Testers is taking their traffic.
  digest: z
    .object({
      since: z.string(),
      checkpoint_spend: z.number(),
      watch_campaigns: z.array(z.object({ id: z.string(), name: z.string() })),
    })
    .optional(),
  protected_negatives: z
    .object({ terms: z.array(z.string()) })
    .passthrough()
    .optional(),
  writes: z.object({
    enabled: z.boolean(),
  }),
  // Which conversion actions the promotion gate reads, and the optional
  // fallback action (e.g. a free sign-up) while the primary action is thin.
  signals: z
    .object({
      primary_action: z.string().default("Sign up"),
      // Actions the campaign goals count (account goals, e.g. QUALIFIED_LEAD +
      // CONVERTED_LEAD from the CRM). Empty → [primary_action].
      primary_actions: z.array(z.string()).default([]),
      // Set to give Testers CAMPAIGN goals (e.g. a sign-up + a demo thank-you
      // page) so it shows early signal; Winners stays on account goals.
      // Testers' warehouse `conversions` = these actions. Empty → primary_actions.
      testing_actions: z.array(z.string()).default([]),
      fallback_action: z.string().default(""),
      fallback_enabled: z.boolean().default(false),
      fallback_when_primary_below: z.number().default(5),
      fallback_min_conversions: z.number().default(2),
      fallback_better_than_avg: z.number().min(1).default(1.25),
      lookback_days: z.number().int().min(7).max(90).default(30),
    })
    .default({}),
  // Ad / landing-page variant tests + Testers write-offs.
  ad_tests: z
    .object({
      lookback_days: z.number().int().min(7).max(90).default(30),
      min_spend_per_ad: z.number().default(750),
      min_winner_conversions: z.number().default(1),
      cpa_multiple: z.number().min(1).default(2),
      group_writeoff_days: z.number().int().min(7).max(60).default(14),
      group_writeoff_spend: z.number().default(1500),
    })
    .default({}),
  // Promoted ads may only land on proven ad landing pages or
  // pages linked from the nav bar / homepage, never a banned destination.
  landing_pages: z
    .object({
      allowed: z
        .array(z.object({ url: z.string().url(), proven: z.boolean().default(false), evidence: z.string().default("") }))
        .default([]),
      banned_paths: z.array(z.string()).default([]),
      by_ad_group: z.record(z.string(), z.string()).default({}),
      // Prefer a segment's own page when the term /
      // ad group names that segment (first matching segment wins, most specific first).
      segments: z
        .array(z.object({ name: z.string(), match: z.string(), pages: z.array(z.string().url()).min(1) }))
        .default([]),
      // Pages that may only serve price-intent terms (e.g. /ads/price-comparison).
      price_only_paths: z.array(z.string()).default([]),
      price_intent: z.string().default("\\b(price|prices|pricing|cost|costs|cheap|cheapest|affordable|fee|fees|quote|plans?)\\b"),
    })
    .default({}),
  seed: z.object({
    max_keywords: z.number().int().min(1).max(80),
    min_search_volume: z.number().int().min(0),
    match_type: z.enum(["PHRASE", "BROAD"]),
    location_code: z.number().int(),
    language_code: z.string().min(1),
    testing_ad_group_id: z.string(),
    target: z.string(),
  }),
});

export type ClientConfig = z.infer<typeof clientConfigSchema>;
export type LoadedClientConfig = ClientConfig & {
  nameListDrops: DroppedNameList[];
};
export type CampaignRole = "testing" | "winners" | "brand";

/**
 * Filter name lists here — not in the Zod transform — so drops hang
 * off the parsed object instead of a module global. loadClientConfig
 * and the dashboard already hold this value.
 */
export function parseClientConfig(raw: unknown): LoadedClientConfig {
  const parsed = clientConfigSchema.parse(raw);
  const competitor = keepNameShaped(
    parsed.promotion.competitor_names,
    "competitor_names",
  );
  const brand = keepNameShaped(parsed.promotion.brand_terms, "brand_terms");
  return {
    ...parsed,
    promotion: {
      ...parsed.promotion,
      competitor_names: competitor.kept,
      brand_terms: brand.kept,
    },
    nameListDrops: [
      { label: "competitor_names", entries: competitor.dropped },
      { label: "brand_terms", entries: brand.dropped },
    ].filter((row) => row.entries.length),
  };
}

export function campaignId(
  client: ClientConfig,
  role: CampaignRole,
): string | null {
  const id =
    role === "testing"
      ? client.campaigns.testing_campaign_id
      : role === "winners"
        ? client.campaigns.winners_campaign_id
        : client.campaigns.brand_protection_campaign_id;
  return id.trim() === "" ? null : id;
}

export function campaignRole(
  client: ClientConfig,
  id: string,
): CampaignRole | "other" {
  if (id === client.campaigns.testing_campaign_id) return "testing";
  if (id === client.campaigns.winners_campaign_id) return "winners";
  if (id === client.campaigns.brand_protection_campaign_id) return "brand";
  return "other";
}

export function normKey(value: string): string {
  return value.toLowerCase().replace(/\s+/g, " ").trim();
}

/** Actions counted as "primary" conversions (the account goals — Winners' bar). */
export function primaryActions(client: ClientConfig): string[] {
  return client.signals.primary_actions.length
    ? client.signals.primary_actions
    : [client.signals.primary_action];
}

/** Actions Testers' campaign goal counts (what its warehouse `conversions` are). */
export function testingActions(client: ClientConfig): string[] {
  return client.signals.testing_actions.length ? client.signals.testing_actions : primaryActions(client);
}

/** PLG fallback applies only while it is not already one of Testers' goal actions. */
export function fallbackActive(client: ClientConfig): boolean {
  const fb = client.signals.fallback_action.toLowerCase();
  return client.signals.fallback_enabled && fb.length > 0 && !testingActions(client).some((a) => a.toLowerCase() === fb);
}

/** The goal actions a campaign's `conversions` column counts. */
export function goalActions(client: ClientConfig, campaign: "testing" | "winners"): string[] {
  return campaign === "testing" ? testingActions(client) : primaryActions(client);
}

export function writesEnabled(client: ClientConfig): boolean {
  return client.writes.enabled;
}
