import { buyerDepartments, competitorPatterns } from "./company";
import { COMPETITORS, COMPETITOR_LABEL } from "./fields";

// Provider adapters: how to ask one Graphed Tool for one account, what it costs,
// and how its result becomes observations. Prices are the catalog list prices read
// 2026-10-28 (`graphed tools catalog detail <id>`); `npm run enrich -- prices`
// re-reads them before any plan is approved. 1 credit = 1¢.

export type Group = "brand_age" | "revenue" | "international" | "competitor_tech" | "firmographics" | "marketplace" | "social";

export const GROUPS: Record<Group, { label: string; fields: string[]; freshnessDays: number }> = {
  brand_age: { label: "Store / brand age", fields: ["store_created_date", "founded_year_est"], freshnessDays: 365 },
  revenue: { label: "Revenue estimate", fields: ["revenue_annual_usd"], freshnessDays: 180 },
  international: { label: "Currency selector / international", fields: ["has_currency_selector", "currencies", "markets", "international_score"], freshnessDays: 180 },
  // One tech_<key> field per competitor in clients/company.json, plus the raw stack.
  competitor_tech: {
    label: COMPETITORS.length ? `Competitor technology (${COMPETITORS.map((c) => COMPETITOR_LABEL[c]).join(", ")})` : "Competitor technology",
    fields: [...COMPETITORS.map((c) => `tech_${c}`), "tech_stack"],
    freshnessDays: 90,
  },
  firmographics: { label: "Firmographics (employees, LinkedIn, founded year)", fields: ["employee_range", "linkedin_url", "founded_year_est"], freshnessDays: 180 },
  marketplace: { label: "Amazon presence", fields: ["marketplace_amazon"], freshnessDays: 90 },
  social: { label: "Instagram followers", fields: ["instagram_followers"], freshnessDays: 180 },
};

export interface AccountForEnrichment {
  id: string;
  domain: string;
  name: string | null;
  platform: string | null;
  hosted_store: boolean;
  tam_segment: string | null;
  instagram_url: string | null;
}

export interface ParsedObservation {
  field: string;
  value: unknown;
  confidence: "confirmed" | "likely" | "estimate" | "reported";
  method: string;
  sourceUrl?: string | null;
  evidence?: unknown;
  eventDate?: string | null;
}

export interface ParseResult {
  observations: ParsedObservation[];
  /** groups the run answered — with a value or a supported negative */
  answered: Group[];
  notes: string[];
}

export interface Adapter {
  key: string;
  toolId: string;
  /** bump when input or parsing changes: a new version is a new work key (no stale reuse) */
  inputVersion: number;
  groups: Group[];
  /** list price per call, USD */
  unitUsd: number;
  /** worst-case charge for one call (covers per-result billing), USD */
  maxUsd: number;
  applies(a: AccountForEnrichment): boolean;
  /** narrows `groups` per account (default: every group) */
  covers?(a: AccountForEnrichment, g: Group): boolean;
  input(a: AccountForEnrichment, groups: Group[]): Record<string, unknown>;
  /** shrinks a large provider result to the evidence worth storing (parse sees the compacted form) */
  compact?(result: unknown): unknown;
  parse(result: unknown, a: AccountForEnrichment): ParseResult;
}

function competitorObservations(names: string[], method: string): ParsedObservation[] {
  const obs: ParsedObservation[] = [];
  for (const [comp, re] of Object.entries(competitorPatterns())) {
    const hits = names.filter((n) => re.test(n));
    // A no-match is NOT proof of non-use: only positive detections are written.
    if (hits.length) obs.push({ field: `tech_${comp}`, value: "likely", confidence: "likely", method, evidence: { matched: [...new Set(hits)].slice(0, 5) } });
  }
  return obs;
}

const first = <T>(r: unknown): T | undefined => (Array.isArray(r) ? (r[0] as T) : (r as T));

// ---------------------------------------------------------------------------

export const shopifyAnalyzer: Adapter = {
  key: "shopify_analyzer",
  toolId: "apify:apivault_labs~shopify-store-analyzer",
  inputVersion: 1,
  groups: ["brand_age", "revenue", "international", "competitor_tech"],
  unitUsd: 0.01035,
  maxUsd: 0.01035 * 2, // one store per run; ×2 headroom for a possible comparison/extra record
  applies: (a) => (a.platform ?? "").toLowerCase().includes("shopify"),
  input: (a, groups) => ({
    mode: "analyze",
    storeUrls: [a.domain],
    // account-only: no contacts, no product crawls beyond what's needed
    extractContact: false,
    deepContactCrawl: false,
    enrichContacts: false,
    extractSocials: false,
    extractPromo: false,
    extractReviewsAggregate: false,
    extractCollections: false,
    extractSitemap: false,
    extractVelocity: false,
    extractPolicyDetails: false,
    extractDerivedSignals: false,
    generateComparison: false,
    trackChanges: false,
    productSampleSize: 25,
    extractBrandAge: groups.includes("brand_age"),
    extractTraffic: groups.includes("revenue"),
    extractRevenueEstimate: groups.includes("revenue"),
    extractInternational: groups.includes("international"),
    extractTechStack: groups.includes("competitor_tech"),
    extractShopifyMeta: true,
  }),
  parse(result, a) {
    const item = (Array.isArray(result) ? result.find((r) => r && typeof r === "object" && !("comparison" in (r as object))) : result) as Record<string, unknown> | undefined;
    const obs: ParsedObservation[] = [];
    const answered = new Set<Group>();
    const notes: string[] = [];
    if (!item) return { observations: [], answered: [], notes: ["empty result"] };
    const method = "Shopify Store Analyzer (Apify) — provider estimate";
    const founded = Number(item.estimated_founded_year);
    if (Number.isFinite(founded) && founded > 1990) {
      obs.push({ field: "founded_year_est", value: founded, confidence: "estimate", method: `${method}; Wayback/SSL history — first snapshot ≠ launch date`, evidence: { estimated_brand_age_years: item.estimated_brand_age_years } });
      answered.add("brand_age");
    }
    const rev = item.revenue_estimate as Record<string, unknown> | undefined;
    const annual = rev ? Number(rev.annualized_revenue ?? rev.annual_revenue ?? rev.annualizedRevenue ?? (Number(rev.monthly_revenue) * 12)) : NaN;
    if (Number.isFinite(annual) && annual > 0) {
      obs.push({ field: "revenue_annual_usd", value: Math.round(annual), confidence: "estimate", method: `${method}; traffic × conversion model`, evidence: { revenue_estimate: rev, currency: item.currency } });
      answered.add("revenue");
    }
    const intl = item.international as Record<string, unknown> | undefined;
    const switcher = intl?.currency_switcher ?? intl?.has_currency_switcher ?? item.has_currency_switcher;
    if (typeof switcher === "boolean") { obs.push({ field: "has_currency_selector", value: switcher, confidence: "estimate", method }); answered.add("international"); }
    if (Array.isArray(item.markets) && item.markets.length) obs.push({ field: "markets", value: item.markets, confidence: "estimate", method: `${method}; hreflang` });
    if (Number.isFinite(Number(item.international_expansion_score))) { obs.push({ field: "international_score", value: Number(item.international_expansion_score), confidence: "estimate", method }); answered.add("international"); }
    const stack = Array.isArray(item.tech_stack) ? (item.tech_stack as unknown[]).map(String) : null;
    if (stack) {
      obs.push({ field: "tech_stack", value: stack, confidence: "likely", method: `${method}; homepage app detection` });
      obs.push(...competitorObservations(stack, `${method}; homepage app detection`));
      answered.add("competitor_tech");
      notes.push("tech scan covers ~60 Shopify apps; competitor tools may be invisible to it (no-match ≠ non-use)");
    }
    if (item.platform && !String(item.platform).toLowerCase().includes("shopify")) notes.push(`provider says platform=${String(item.platform)}`);
    void a;
    return { observations: obs, answered: [...answered], notes };
  },
};

/** DataForSEO response → its first domain_technology_item (raw response, task list, or bare item). */
function dfsItem(result: unknown): Record<string, unknown> | undefined {
  const r = first<Record<string, unknown>>(result);
  const tasks = r?.tasks as { result?: Record<string, unknown>[] }[] | undefined;
  if (tasks) return tasks[0]?.result?.[0];
  if (Array.isArray(r?.result)) return (r.result as Record<string, unknown>[])[0];
  return r?.technologies ? r : undefined;
}

export const domainTechnologies: Adapter = {
  key: "dataforseo_tech",
  toolId: "dataforseo:technologies.domain_technologies.live",
  inputVersion: 2,
  groups: ["competitor_tech"],
  unitUsd: 0.0138,
  maxUsd: 0.0138,
  applies: (a) => !a.hosted_store,
  input: (a) => ({ target: a.domain }),
  parse(result) {
    const item = dfsItem(result);
    const method = "DataForSEO domain technologies (storefront scan)";
    if (!item) return { observations: [], answered: [], notes: ["no technology item returned"] };
    // technologies = { group: { category: [names] } } — only these are technologies (not titles, countries or status text).
    const byCategory: Record<string, string[]> = {};
    for (const cats of Object.values((item.technologies ?? {}) as Record<string, Record<string, unknown>>)) {
      for (const [cat, names] of Object.entries(cats ?? {})) if (Array.isArray(names)) byCategory[cat] = [...new Set([...(byCategory[cat] ?? []), ...names.map(String)])];
    }
    const techList = [...new Set(Object.values(byCategory).flat())];
    const obs: ParsedObservation[] = [{ field: "tech_stack", value: techList, confidence: "likely", method, evidence: { categories: byCategory, last_visited: item.last_visited ?? null } }];
    obs.push(...competitorObservations(techList, method));
    return { observations: obs, answered: ["competitor_tech"], notes: techList.length ? ["storefront scan: server-side tools are usually invisible (no-match ≠ non-use)"] : ["no technologies detected"] };
  },
};

/**
 * Funding and growth from an Apollo organization (2026-11-04): stand-ins for revenue and headcount,
 * which lag for young companies. headcount growth is a fraction (0.25 = +25%); buyer team =
 * Apollo's departmental headcount summed over company.json buyer_departments (default marketing).
 */
export function apolloGrowthObservations(org: Record<string, unknown>, method = "Apollo organization enrich"): ParsedObservation[] {
  const obs: ParsedObservation[] = [];
  const stage = typeof org.latest_funding_stage === "string" ? org.latest_funding_stage : null;
  if (stage) obs.push({ field: "latest_funding_stage", value: stage, confidence: "reported", method });
  const date = typeof org.latest_funding_round_date === "string" ? org.latest_funding_round_date.slice(0, 10) : null;
  if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) obs.push({ field: "latest_funding_date", value: date, confidence: "reported", method, eventDate: date });
  const total = Number(org.total_funding);
  if (Number.isFinite(total) && total > 0) obs.push({ field: "total_funding_usd", value: Math.round(total), confidence: "reported", method });
  for (const [field, key] of [["headcount_growth_6m", "organization_headcount_six_month_growth"], ["headcount_growth_12m", "organization_headcount_twelve_month_growth"]] as const) {
    const v = Number(org[key]);
    if (org[key] !== null && org[key] !== undefined && Number.isFinite(v)) obs.push({ field, value: Math.round(v * 1000) / 1000, confidence: "estimate", method });
  }
  const dept = org.departmental_head_count as Record<string, number> | null | undefined;
  if (dept && typeof dept === "object") {
    const depts = buyerDepartments();
    const size = depts.reduce((n, k) => n + (Number(dept[k]) || 0), 0);
    obs.push({ field: "buyer_team_size", value: size, confidence: "estimate", method: `${method}; ${depts.join(" + ")} departments` });
  }
  return obs;
}

export const apolloOrg: Adapter = {
  key: "apollo_org",
  toolId: "apollo:organizations.enrich",
  inputVersion: 1,
  groups: ["firmographics", "brand_age", "revenue"],
  unitUsd: 0.0092,
  maxUsd: 0.0092,
  applies: (a) => !a.hosted_store,
  // Ecom revenue comes from Store Leads / the Shopify analyzer; Apollo's figure is for SaaS and other B2B accounts.
  covers: (a, g) => g !== "revenue" || a.tam_segment !== "ecommerce",
  input: (a) => ({ domain: a.domain }),
  parse(result, a) {
    const org = (first<Record<string, unknown>>(result)?.organization ?? first<Record<string, unknown>>(result)) as Record<string, unknown> | undefined;
    const obs: ParsedObservation[] = [];
    const answered = new Set<Group>();
    if (!org || typeof org !== "object") return { observations: [], answered: [], notes: ["no organization returned"] };
    const method = "Apollo organization enrich";
    const emp = Number(org.estimated_num_employees);
    if (Number.isFinite(emp) && emp > 0) { obs.push({ field: "employee_range", value: bucketEmployees(emp), confidence: "estimate", method, evidence: { estimated_num_employees: emp } }); answered.add("firmographics"); }
    if (typeof org.linkedin_url === "string" && org.linkedin_url) { obs.push({ field: "linkedin_url", value: org.linkedin_url, confidence: "likely", method }); answered.add("firmographics"); }
    const fy = Number(org.founded_year);
    if (Number.isFinite(fy) && fy > 1800) { obs.push({ field: "founded_year_est", value: fy, confidence: "estimate", method: `${method}; founded_year` }); answered.add("brand_age"); }
    const rev = Number(org.annual_revenue);
    if (a.tam_segment !== "ecommerce" && Number.isFinite(rev) && rev > 0) {
      obs.push({ field: "revenue_annual_usd", value: Math.round(rev), confidence: "estimate", method: `${method}; annual_revenue`, evidence: { annual_revenue_printed: org.annual_revenue_printed ?? null } });
      answered.add("revenue");
    }
    obs.push(...apolloGrowthObservations(org, method));
    return { observations: obs, answered: [...answered], notes: [] };
  },
};

const IG_HANDLE = /instagram\.com\/([A-Za-z0-9_.]{1,30})/i;

export const instagramProfile: Adapter = {
  key: "instagram_profile",
  toolId: "scrapecreators:v1/instagram/profile",
  inputVersion: 1,
  groups: ["social"],
  unitUsd: 0.002162,
  maxUsd: 0.002162,
  applies: (a) => !!a.instagram_url && IG_HANDLE.test(a.instagram_url),
  input: (a) => ({ handle: IG_HANDLE.exec(a.instagram_url!)![1], trim: true }),
  // A full profile is ~220 KB (recent posts, related profiles); keep only what we read.
  compact(result) {
    const d = first<Record<string, unknown>>(result);
    const u = ((d?.data as Record<string, unknown> | undefined)?.user ?? null) as Record<string, unknown> | null;
    if (!u) return { user: null, success: d?.success ?? null, status: d?.status ?? null };
    const count = (k: string) => (u[k] as { count?: number } | undefined)?.count ?? null;
    return {
      user: {
        username: u.username, full_name: u.full_name, followers: count("edge_followed_by"), following: count("edge_follow"), posts: count("edge_owner_to_timeline_media"),
        is_verified: u.is_verified, is_private: u.is_private, is_business_account: u.is_business_account, category_name: u.category_name, external_url: u.external_url,
      },
    };
  },
  parse(result) {
    const u = (first<Record<string, unknown>>(result)?.user ?? null) as Record<string, unknown> | null;
    const followers = Number(u?.followers);
    if (!u || !Number.isFinite(followers)) return { observations: [], answered: [], notes: ["Instagram profile not found"] };
    const method = `ScrapeCreators Instagram profile @${String(u.username)}`;
    return { observations: [{ field: "instagram_followers", value: followers, confidence: "reported", method, evidence: u }], answered: ["social"], notes: [] };
  },
};

// Names too generic to search Amazon with (sheet placeholders that survived import).
const GENERIC_NAME = /^(checkout|cart|shop|store|home|official|online|products?|my account|login|sign in)$/i;

/** Only a brand storefront or a product page on amazon.com counts — not Amazon Pay, AWS, developer docs, etc. */
function isAmazonListing(link: string): boolean {
  try {
    const u = new URL(link);
    if (!/^(www\.)?amazon\.com$/.test(u.hostname)) return false;
    return /^\/(stores\/|dp\/|gp\/product\/|[^/]+\/dp\/)/.test(u.pathname);
  } catch {
    return false;
  }
}

export const amazonSearch: Adapter = {
  key: "serper_amazon",
  toolId: "serper:search",
  inputVersion: 2,
  groups: ["marketplace"],
  unitUsd: 0.00115,
  maxUsd: 0.00115,
  applies: (a) => !!a.name && a.name.trim().length >= 3 && !GENERIC_NAME.test(a.name.trim()),
  input: (a) => ({ q: `site:amazon.com "${a.name}"`, num: 10, gl: "us" }),
  parse(result, a) {
    const organic = ((result as Record<string, unknown>)?.organic ?? first<Record<string, unknown>>(result)?.organic ?? []) as { link?: string; title?: string }[];
    const brand = (a.name ?? "").trim().toLowerCase();
    if (!brand || GENERIC_NAME.test(brand)) return { observations: [], answered: [], notes: ["name too generic to match"] };
    const hits = organic.filter((o) => o.link && isAmazonListing(o.link) && ((o.title ?? "").toLowerCase().includes(brand) || o.link.toLowerCase().includes(brand.replace(/\s+/g, ""))));
    // A search hit is 'possible' until someone verifies the listing is the same brand.
    const obs: ParsedObservation[] = hits.length
      ? [{ field: "marketplace_amazon", value: "possible", confidence: "likely", method: "Serper search site:amazon.com — storefront/product page, unverified", sourceUrl: hits[0].link ?? null, evidence: { urls: hits.slice(0, 5).map((h) => h.link) } }]
      : [];
    return { observations: obs, answered: hits.length ? ["marketplace"] : [], notes: hits.length ? [] : ["no matching Amazon storefront/product page (not proof of absence)"] };
  },
};

function bucketEmployees(n: number): string {
  const bands: [number, string][] = [[10, "1-10"], [50, "11-50"], [200, "51-200"], [500, "201-500"], [1000, "501-1,000"], [5000, "1,001-5,000"], [10000, "5,001-10,000"]];
  for (const [max, label] of bands) if (n <= max) return label;
  return "10,001+";
}

export const ADAPTERS: Adapter[] = [shopifyAnalyzer, domainTechnologies, apolloOrg, amazonSearch, instagramProfile];
export const ADAPTER_BY_KEY = new Map(ADAPTERS.map((a) => [a.key, a]));

