import type { ClientConfig } from "../types";

export function sampleClient(
  overrides: Partial<ClientConfig> = {},
): ClientConfig {
  return {
    client_key: "default",
    display_name: "Acme",
    product_one_liner: "AI analytics",
    google_ads: {
      customer_id: "1234567890",
      login_customer_id: "1234567890",
    },
    campaigns: {
      testing_campaign_id: "1",
      testing_campaign_name: "testing",
      winners_campaign_id: "2",
      winners_campaign_name: "winners",
      brand_protection_campaign_id: "3",
      brand_protection_campaign_name: "brand",
    },
    thresholds: {
      target_cpa: 150,
      min_conversions: 1,
      waste_min_spend: 25,
      lookback_days: 30,
      success_cpa_target: 250,
    },
    winners_guardrails: {
      target_cpa: 500,
      demote_min_spend: 300,
      demote_cpa_multiple: 2,
    },
    budget: {
      testing_share: 0.2,
      winners_share: 0.8,
      max_daily_shift_pct: 0.1,
      max_total_daily_budget: 600,
    },
    agent: {
      loop_owns_promotions: false,
      max_writes_per_run: 20,
      max_api_operations_per_run: 200,
    },
    safeguard: {
      impressions_drop_pct: 0.5,
      pacing_floor_pct: 0.5,
      recent_days: 3,
      baseline_days: 7,
      min_baseline_impressions: 50,
    },
    promotion: {
      landing_page_url: "https://www.example.com/",
      brand_headline: "Acme",
      descriptions: ["Ask your data anything.", "Warehouse-native AI."],
      headline_pool: ["Ask Your Data Anything", "AI Analytics For Teams"],
      competitor_policy: "refuse",
      competitor_names: [],
      brand_terms: [],
    },
    relevance: {
      product_context: "Acme is AI analytics software.",
      min_confidence: 0.6,
    },
    metrics: {
      googleAdsSchema: "google_ads_example",
    },
    writes: {
      enabled: false,
    },
    signals: {
      primary_action: "CRM - Qualified Lead",
      primary_actions: [],
      testing_actions: [],
      fallback_action: "Free Sign Up",
      fallback_enabled: true,
      fallback_when_primary_below: 5,
      fallback_min_conversions: 2,
      fallback_better_than_avg: 1.25,
      lookback_days: 30,
    },
    ad_tests: {
      lookback_days: 30,
      min_spend_per_ad: 750,
      min_winner_conversions: 1,
      cpa_multiple: 2,
      group_writeoff_days: 14,
      group_writeoff_spend: 1500,
    },
    landing_pages: {
      allowed: [{ url: "https://www.example.com/", proven: true, evidence: "" }],
      banned_paths: [],
      by_ad_group: {},
      segments: [],
      price_only_paths: [],
      price_intent: "\\b(price|pricing|cost)\\b",
    },
    seed: {
      max_keywords: 25,
      min_search_volume: 10,
      match_type: "PHRASE",
      location_code: 2840,
      language_code: "en",
      testing_ad_group_id: "",
      target: "",
    },
    ...overrides,
  };
}
