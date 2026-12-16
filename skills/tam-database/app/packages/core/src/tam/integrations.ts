import { companyName, competitorPatterns } from "./company";

// Integration gaps: which integration a prospect asked for and we didn't have.
//
// Two sources feed accounts.integration_gaps (integration-gaps.ts):
//   - a HubSpot deal property for the missing integration (clients/hubspot.json fields.missing_integration;
//     messy free text, one short value per deal)
//   - the real lost-reason read from calls (lost_reason_detail / lost_revisit_when, a model-written sentence)
//
// One slug per product. Product names that are also ordinary context in a sentence (Shopify, HubSpot, Stripe, ...)
// are `weak`: they only count from the structured deal field, because in a call summary they usually just describe
// the stack. The list below is a starter set of common marketing / sales tools: add the products your buyers ask for.
// A short unknown value in the deal field still becomes its own slug, so nothing is silently dropped.

export interface IntegrationDef {
  slug: string;
  label: string;
  /** Always counts. */
  match: RegExp[];
  /** Counts only from the structured deal field (short values); ignored in sentences. */
  weak?: RegExp[];
}

const d = (slug: string, label: string, match: RegExp[], weak?: RegExp[]): IntegrationDef => ({ slug, label, match, weak });

// Order matters: specific products first, because a matched span is removed before the next entry runs
// ("salesforce commerce" must not also count as "salesforce").
export const INTEGRATIONS: IntegrationDef[] = [
  d("google_ads", "Google Ads", [/google\s*ads|adwords/]),
  d("meta_ads", "Meta Ads", [/(meta|facebook|fb)\s*ads/]),
  d("linkedin_ads", "LinkedIn Ads", [/linked\s?in\s*ads/]),
  d("tiktok_ads", "TikTok Ads", [/tik\s?tok\s*ads/]),
  d("ga4", "Google Analytics 4", [/\bga4\b|google\s+analytics/]),
  d("search_console", "Google Search Console", [/search\s+console/]),
  d("klaviyo", "Klaviyo", [/klaviyo/]),
  d("mailchimp", "Mailchimp", [/mailchimp/]),
  d("marketo", "Marketo", [/marketo/]),
  d("pardot", "Pardot (Account Engagement)", [/pardot|account\s+engagement/]),
  d("intercom", "Intercom", [/intercom/]),
  d("zendesk", "Zendesk", [/zendesk/]),
  d("segment", "Segment", [/segment\.(com|io)|twilio\s+segment/], [/\bsegment\b/]),
  d("snowflake", "Snowflake", [/snowflake/]),
  d("bigquery", "BigQuery", [/big\s?query/]),
  d("slack", "Slack", [/slack\s+(integration|app)/], [/\bslack\b/]),
  d("pipedrive", "Pipedrive", [/pipedrive/]),
  d("attio", "Attio", [/\battio\b/]),
  d("zoho_crm", "Zoho CRM", [/zoho\s?crm/], [/zoho/]),
  d("salesforce_commerce", "Salesforce Commerce Cloud", [/salesforce\s+(commerce|cloud)|demandware|commerce\s+cloud/]),
  d("salesforce", "Salesforce", [/salesforce/]),
  d("hubspot", "HubSpot", [], [/hubspot/]),
  d("magento", "Magento (Adobe Commerce)", [/magento|adobe\s+commerce/]),
  d("shopify", "Shopify", [], [/shopify/]),
  d("woocommerce", "WooCommerce", [], [/\bwoo(\s?commerce)?\b/]),
  d("bigcommerce", "BigCommerce", [], [/big\s?commerce/]),
  d("amazon", "Amazon", [/amazon/]),
  d("stripe", "Stripe", [], [/\bstripe\b/]),
  d("quickbooks", "QuickBooks", [], [/quick\s?books?|\bqbo\b/]),
  d("custom", "Custom or in-house system", [/\b(custom|homegrown|home\s?grown|in.house)\s+(\w+\s+)?(crm|system|platform|stack)\b|\bhomegrown\b/]),
];

export const INTEGRATION_BY_SLUG = new Map(INTEGRATIONS.map((i) => [i.slug, i]));

/** Our own name and the competitors (clients/company.json) show up as context, never as an integration gap. */
function contextOnly(): RegExp[] {
  const us = companyName().toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return [new RegExp(`\\b${us}\\b`, "gi"), ...Object.values(competitorPatterns()).map((re) => new RegExp(re.source, "gi"))];
}

const JUNK = /^(none|no|n\/?a|na|tbd|tba|unknown|unsure|\?+|-+|null|nothing|not sure|will ask.*|(custom |direct |full )?api('?s)?\b.*)$/;
const SEGMENTS = /[,;+&\n]|\sand\s|\sor\s|\.\s|\s\/\s/;

export function integrationLabel(slug: string): string {
  const def = INTEGRATION_BY_SLUG.get(slug);
  return def?.label ?? slug.split("_").filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");
}

/** A slug from an unrecognized but short value in the structured deal field, so nothing is silently dropped. */
export function slugFromValue(value: string): string | null {
  const cleaned = value.toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  const words = value.trim().split(/\s+/).length;
  return cleaned.length >= 2 && cleaned.length <= 40 && words <= 4 ? cleaned : null;
}

export interface GapParse {
  slugs: string[];
  /** Structured values nothing in the dictionary matched and that were too long to become a slug. */
  unparsed: string | null;
}

/**
 * Integration gaps named in a piece of text.
 *   structured: the HubSpot deal field (a short value like "Salesforce, Amazon"); product names count on their own
 *               and unknown short values become their own slug.
 *   otherwise:  a model-written sentence; only distinctive product names count.
 */
export function parseIntegrationGaps(text: string | null | undefined, opts: { structured?: boolean } = {}): GapParse {
  const raw = (text ?? "").replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim().toLowerCase();
  if (!raw || JUNK.test(raw)) return { slugs: [], unparsed: null };
  const structured = !!opts.structured;
  // Weak names are trusted in short deal-field values; in a long sentence they only describe the stack.
  const allowWeak = structured && raw.split(/\s+/).length <= 6;
  const found = new Set<string>();
  const context = contextOnly();
  for (const seg0 of raw.split(SEGMENTS)) {
    let seg = ` ${seg0.trim()} `;
    for (const re of context) seg = seg.replace(re, " ");
    for (const def of INTEGRATIONS) {
      const patterns = [...def.match, ...(def.weak && allowWeak ? def.weak : [])];
      for (const re of patterns) {
        const m = re.exec(seg);
        if (!m) continue;
        found.add(def.slug);
        seg = seg.slice(0, m.index) + " " + seg.slice(m.index + m[0].length);
        break;
      }
    }
  }
  if (found.size || !structured) return { slugs: [...found], unparsed: null };
  const slug = slugFromValue(raw);
  return slug ? { slugs: [slug], unparsed: null } : { slugs: [], unparsed: raw.slice(0, 120) };
}

export function extractIntegrationGaps(text: string | null | undefined, opts: { structured?: boolean } = {}): string[] {
  return parseIntegrationGaps(text, opts).slugs;
}

// ---- shipped registry (app_settings key integrations_shipped, JSON array) -----------------------------------------

export const SHIPPED_SETTING = "integrations_shipped";

export interface ShippedIntegration {
  slug: string;
  shipped_at: string; // YYYY-MM-DD
  note: string;
}

export const SLUG_PATTERN = /^[a-z0-9][a-z0-9_]{0,59}$/;

/** Parses the stored value; anything malformed is dropped, never thrown. */
export function parseShipped(value: unknown): ShippedIntegration[] {
  let v = value;
  if (typeof v === "string") {
    try {
      v = JSON.parse(v);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(v)) return [];
  const out = new Map<string, ShippedIntegration>();
  for (const e of v) {
    if (!e || typeof e !== "object") continue;
    const { slug, shipped_at, note } = e as Record<string, unknown>;
    if (typeof slug !== "string" || !SLUG_PATTERN.test(slug) || typeof shipped_at !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(shipped_at)) continue;
    out.set(slug, { slug, shipped_at: shipped_at.slice(0, 10), note: typeof note === "string" ? note : "" });
  }
  return [...out.values()].sort((a, b) => b.shipped_at.localeCompare(a.shipped_at) || a.slug.localeCompare(b.slug));
}

export function shipIntegration(list: ShippedIntegration[], entry: ShippedIntegration): ShippedIntegration[] {
  return parseShipped([...list.filter((e) => e.slug !== entry.slug), entry]);
}

export function unshipIntegration(list: ShippedIntegration[], slug: string): ShippedIntegration[] {
  return list.filter((e) => e.slug !== slug);
}

/** "Oct 2026" for the why-now tag. */
export function shippedMonth(day: string): string {
  return new Date(`${day.slice(0, 10)}T12:00:00Z`).toLocaleString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
}
