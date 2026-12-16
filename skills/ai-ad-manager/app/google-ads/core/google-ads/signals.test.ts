import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  priceOnlyBlocked,
  segmentPage,
  fallbackQualifies,
  getTermSignals,
  landingPageAllowed,
  resolvePromotionLandingPage,
  type SignalsSnapshot,
} from "./signals";
import { sampleClient } from "./test/fixtures";

function siteClient() {
  const base = sampleClient();
  return {
    ...base,
    landing_pages: {
      allowed: [
        { url: "https://example.com/", proven: true, evidence: "" },
        { url: "https://example.com/ads/ecommerce", proven: true, evidence: "" },
        { url: "https://example.com/product/api", proven: false, evidence: "" },
        { url: "https://example.com/ads/saas-2", proven: false, evidence: "" },
        { url: "https://example.com/ads/price-comparison", proven: true, evidence: "" },
      ],
      banned_paths: ["/book-demo", "/solutions/saas", "/ads/ecommerce-b"],
      by_ad_group: { "API": "https://example.com/product/api" },
      segments: [
        { name: "saas", match: "\\bsaas\\b|software as a service", pages: ["https://example.com/ads/saas-2"] },
      ],
      price_only_paths: ["/ads/price-comparison"],
      price_intent: "\\b(price|pricing|cost|cheap|plans?)\\b",
    },
    promotion: { ...base.promotion, landing_page_url: "https://example.com/" },
  };
}

function snap(overrides: Partial<SignalsSnapshot> = {}): SignalsSnapshot {
  return {
    lookbackDays: 30,
    primaryAction: "CRM - Qualified Lead",
    fallbackAction: "Free Sign Up",
    totals: { clicks: 1000, cost: 20000, primary: 1, fallback: 20, offline: 0 },
    primaryThin: true,
    avgCostPerFallback: 1000,
    avgFallbackRate: 0.02,
    terms: [
      { term: "crm api", adGroupId: "9", clicks: 50, cost: 1200, primary: 0, fallback: 3, offline: 0 },
      { term: "lead scoring tool", adGroupId: "8", clicks: 100, cost: 3000, primary: 0, fallback: 3, offline: 0 },
      { term: "invoice automation software", adGroupId: "7", clicks: 20, cost: 300, primary: 0, fallback: 1, offline: 0 },
    ],
    ...overrides,
  };
}

describe("fallbackQualifies (Free Sign Up)", () => {
  it("promotes a term clearly above the Testers average", () => {
    // $400/signup vs $1,000 avg; 6% rate vs 2% avg
    const r = fallbackQualifies(sampleClient(), snap(), "crm api");
    assert.equal(r.ok, true, r.reason);
  });
  it("refuses an average-cost term", () => {
    // $1,000/signup — not 1.25x better than the $1,000 average
    const r = fallbackQualifies(sampleClient(), snap(), "lead scoring tool");
    assert.equal(r.ok, false);
    assert.match(r.reason, /not 1.25× better/);
  });
  it("refuses below the minimum signup count", () => {
    const r = fallbackQualifies(sampleClient(), snap(), "invoice automation software");
    assert.equal(r.ok, false);
    assert.match(r.reason, /< 2/);
  });
  it("does not apply once the primary action has enough data", () => {
    const r = fallbackQualifies(sampleClient(), snap({ primaryThin: false }), "crm api");
    assert.equal(r.ok, false);
    assert.match(r.reason, /judge on the primary action/);
  });
});

describe("getTermSignals", () => {
  it("splits conversions by action and computes Testers averages", async () => {
    const ads = {
      search: async <T>(q: string): Promise<T[]> =>
        (q.includes("conversion_action_name")
          ? [
              { searchTermView: { searchTerm: "CRM API" }, adGroup: { id: "9" }, segments: { conversionActionName: "Free Sign Up" }, metrics: { allConversions: 3 } },
              { searchTermView: { searchTerm: "crm api" }, adGroup: { id: "9" }, segments: { conversionActionName: "CRM - Qualified Lead" }, metrics: { allConversions: 1 } },
              { searchTermView: { searchTerm: "crm api" }, adGroup: { id: "9" }, segments: { conversionActionName: "Get Started | View" }, metrics: { allConversions: 9 } },
            ]
          : [
              { searchTermView: { searchTerm: "crm api" }, adGroup: { id: "9" }, metrics: { clicks: 30, costMicros: 900_000_000 } },
              { searchTermView: { searchTerm: "lead scoring tool" }, adGroup: { id: "8" }, metrics: { clicks: 70, costMicros: 2_100_000_000 } },
            ]) as T[],
    };
    const s = await getTermSignals(ads, sampleClient());
    assert.ok(s);
    const api = s.terms.find((t) => t.term === "crm api");
    assert.deepEqual([api?.fallback, api?.primary, api?.clicks, api?.cost], [3, 1, 30, 900]);
    assert.equal(s.totals.fallback, 3);
    assert.equal(s.avgCostPerFallback, 1000);
    assert.equal(s.primaryThin, true);
  });

  it("counts Testers' campaign-goal actions as primary and CRM uploads as offline", async () => {
    const client = sampleClient();
    client.signals.primary_actions = ["CRM - Qualified Lead", "CRM - Opportunity"];
    client.signals.testing_actions = ["Free Sign Up", "Demo Booked"];
    const ads = {
      search: async <T>(q: string): Promise<T[]> =>
        (q.includes("conversion_action_name")
          ? [
              { searchTermView: { searchTerm: "crm api" }, adGroup: { id: "9" }, segments: { conversionActionName: "Free Sign Up" }, metrics: { allConversions: 2 } },
              { searchTermView: { searchTerm: "crm api" }, adGroup: { id: "9" }, segments: { conversionActionName: "Demo Booked" }, metrics: { allConversions: 1 } },
              { searchTermView: { searchTerm: "crm api" }, adGroup: { id: "9" }, segments: { conversionActionName: "CRM - Qualified Lead" }, metrics: { allConversions: 1 } },
            ]
          : [{ searchTermView: { searchTerm: "crm api" }, adGroup: { id: "9" }, metrics: { clicks: 30, costMicros: 900_000_000 } }]) as T[],
    };
    const s = await getTermSignals(ads, client);
    assert.ok(s);
    assert.deepEqual([s.totals.primary, s.totals.fallback, s.totals.offline], [3, 0, 1]);
    assert.equal(s.primaryAction, "Free Sign Up + Demo Booked");
    const r = fallbackQualifies(client, s, "crm api");
    assert.equal(r.ok, false);
    assert.match(r.reason, /already a Testers goal action/);
  });
});

describe("landing pages", () => {
  it("allows allowlisted pages regardless of www / trailing slash", () => {
    const c = siteClient();
    assert.equal(landingPageAllowed(c, "https://www.example.com/ads/ecommerce/"), true);
    assert.equal(landingPageAllowed(c, "https://example.com/?kw=x"), true);
  });
  it("refuses banned and off-list pages", () => {
    const c = siteClient();
    assert.equal(landingPageAllowed(c, "https://example.com/book-demo"), false);
    assert.equal(landingPageAllowed(c, "https://example.com/ads/ecommerce-b"), false);
    assert.equal(landingPageAllowed(c, "https://example.com/blog/crm-guide"), false);
    assert.equal(landingPageAllowed(c, "https://evil.example/ads/ecommerce"), false);
  });
  it("inherits the Testers ad group's page when it is allowed", async () => {
    const ads = { search: async <T>(): Promise<T[]> => [{ adGroup: { name: "Ecommerce" }, adGroupAd: { ad: { finalUrls: ["https://example.com/ads/ecommerce"] } } }] as T[] };
    assert.deepEqual(await resolvePromotionLandingPage(ads, siteClient(), "5"), { url: "https://example.com/ads/ecommerce", source: "testers_ad_group" });
  });
  it("falls back to the theme map, then the default, when the ad group page is banned", async () => {
    const banned = { search: async <T>(): Promise<T[]> => [{ adGroup: { name: "API" }, adGroupAd: { ad: { finalUrls: ["https://example.com/book-demo"] } } }] as T[] };
    assert.deepEqual(await resolvePromotionLandingPage(banned, siteClient(), "5"), { url: "https://example.com/product/api", source: "theme_map" });
    const none = { search: async <T>(): Promise<T[]> => [] as T[] };
    assert.deepEqual(await resolvePromotionLandingPage(none, siteClient(), "5"), { url: "https://example.com/", source: "default" });
  });
});

describe("segment pages and price-only pages", () => {
  it("routes a SaaS term to the SaaS page", async () => {
    const none = { search: async <T>(): Promise<T[]> => [] as T[] };
    assert.deepEqual(await resolvePromotionLandingPage(none, siteClient(), null, "crm for saas companies"),
      { url: "https://example.com/ads/saas-2", source: "segment", segment: "saas", copy: undefined });
  });
  it("keeps /ads/price-comparison for price-intent terms only", () => {
    const c = siteClient();
    assert.equal(priceOnlyBlocked(c, "https://example.com/ads/price-comparison", "pipeline reporting software"), true);
    assert.equal(priceOnlyBlocked(c, "https://example.com/ads/price-comparison", "crm software pricing"), false);
    assert.equal(priceOnlyBlocked(c, "https://example.com/ads/ecommerce", "anything"), false);
  });
  it("skips a price-only Testers page for a non-price term", async () => {
    const ads = { search: async <T>(): Promise<T[]> => [{ adGroup: { name: "Managed services" }, adGroupAd: { ad: { finalUrls: ["https://example.com/ads/price-comparison"] } } }] as T[] };
    assert.deepEqual(await resolvePromotionLandingPage(ads, siteClient(), "5", "outsourcing sales operations"),
      { url: "https://example.com/", source: "default" });
  });
  it("returns null segment when nothing matches", () => {
    assert.equal(segmentPage(siteClient(), "invoice automation services"), null);
  });
});
