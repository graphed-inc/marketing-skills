import { companyName, competitors } from "./company";

// The data dictionary. Every account attribute is a field here; this registry
// drives the migration's typed columns, the importer's header mapping, the
// current-value resolver (observations → accounts columns), the field_definitions
// table, the UI and the API. Adding a research signal = add an entry (and, only
// if it needs a fast typed filter, a column in a new migration). Observations for
// keys without a column are still stored, shown and exported as evidence.

export type FieldType = "text" | "number" | "date" | "bool" | "json";

/** How a field's date should be read. */
export type DateBasis =
  | "event" //            the observation carries the real event date (hire date, visit date)
  | "observed" //         we only know when the value was seen/reported
  | "source_reported"; // a rolling-window flag reported by a source as of its export, no event date

export interface FieldDef {
  key: string;
  label: string;
  type: FieldType;
  /** accounts column holding the current best value (null = observation-only) */
  column: string | null;
  group:
    | "identity"
    | "classification"
    | "firmographics"
    | "store"
    | "signals"
    | "international"
    | "saas"
    | "technology"
    | "marketplace"
    | "crm"
    | "research";
  meaning: string;
  units?: string;
  allowedValues?: string[];
  /** days after which the current value is shown as stale (null = does not go stale) */
  freshnessDays: number | null;
  dateBasis: DateBasis;
  /** rolling-window signals: the flag stops counting this many days after its date */
  windowDays?: number;
  /** "classification" fields keep curated values over provider values; "estimate" fields let the newest well-sourced value win */
  kind: "classification" | "estimate" | "fact";
  /** headers (any case/punctuation) the importer maps to this field */
  headers?: string[];
  version: number;
}

// The vendors we compete with, from clients/company.json (competitors). Read once when this module loads, so
// a change to the file needs a restart / redeploy. Each one gets a tech_<key> field below.
export const COMPETITORS: readonly string[] = competitors().map((c) => c.key);
export type Competitor = string;
export const COMPETITOR_LABEL: Record<Competitor, string> = Object.fromEntries(competitors().map((c) => [c.key, c.name]));

export const FIELDS: FieldDef[] = [
  // identity / firmographics
  { key: "name", label: "Company name", type: "text", column: "name", group: "identity", meaning: "Display name of the company or store.", freshnessDays: null, dateBasis: "observed", kind: "fact", headers: ["company name", "name", "merchant_name", "company", "account name"], version: 1 },
  { key: "linkedin_url", label: "LinkedIn URL", type: "text", column: "linkedin_url", group: "identity", meaning: "Company LinkedIn page.", freshnessDays: null, dateBasis: "observed", kind: "fact", headers: ["linkedin url", "linkedin_url", "company linkedin url"], version: 1 },
  { key: "instagram_url", label: "Instagram", type: "text", column: "instagram_url", group: "identity", meaning: "Brand Instagram profile, as linked from the company's own site or a provider.", freshnessDays: 365, dateBasis: "observed", kind: "fact", headers: ["instagram url", "instagram"], version: 1 },
  { key: "instagram_followers", label: "Instagram followers", type: "number", column: "instagram_followers", group: "identity", units: "followers", meaning: "Follower count of the brand's Instagram profile when last checked. Shown rounded to the nearest thousand.", freshnessDays: 180, dateBasis: "observed", kind: "estimate", version: 1 },
  { key: "employee_range", label: "Employee size range", type: "text", column: "employee_range", group: "firmographics", meaning: "Headcount band as reported by the source.", freshnessDays: 365, dateBasis: "observed", kind: "estimate", headers: ["employee size range", "employees", "employee_count"], version: 1 },
  { key: "hq_city", label: "HQ city", type: "text", column: "hq_city", group: "firmographics", meaning: "Headquarters / business-address city. Not a selling region.", freshnessDays: null, dateBasis: "observed", kind: "fact", headers: ["city"], version: 1 },
  { key: "hq_state", label: "HQ state", type: "text", column: "hq_state", group: "firmographics", meaning: "Headquarters state/province. Not evidence of where the company sells or ships.", freshnessDays: null, dateBasis: "observed", kind: "fact", headers: ["state", "administrative_area_level_1"], version: 1 },
  { key: "hq_country", label: "HQ country", type: "text", column: "hq_country", group: "firmographics", meaning: "Headquarters country.", freshnessDays: null, dateBasis: "observed", kind: "fact", headers: ["country", "country_code"], version: 1 },
  { key: "hq_state_source", label: "HQ state source", type: "text", column: null, group: "firmographics", meaning: "Where the TAM sheet got the HQ state (Store Leads, database HQ, website address, inferred from HQ city). 'inferred' is weaker evidence.", freshnessDays: null, dateBasis: "observed", kind: "fact", headers: ["hq state source"], version: 1 },
  { key: "founded_year_est", label: "Founded year (provider estimate)", type: "number", column: "founded_year_est", group: "firmographics", meaning: "Year the brand likely started (Apollo founded_year or Wayback/SSL estimate). An estimate, not a launch date.", freshnessDays: 730, dateBasis: "observed", kind: "estimate", version: 1 },

  // classification (our own ontology — curated values win)
  { key: "tam_segment", label: "TAM segment", type: "text", column: "tam_segment", group: "classification", meaning: "Which TAM the account belongs to.", allowedValues: ["ecommerce", "saas"], freshnessDays: null, dateBasis: "observed", kind: "classification", headers: ["tam segment", "segment"], version: 1 },
  { key: "industry", label: "Industry", type: "text", column: "industry", group: "classification", meaning: "Industry path as delivered by the TAM sheet (Store Leads / Google-style taxonomy, ' / ' separated).", freshnessDays: null, dateBasis: "observed", kind: "classification", headers: ["industry", "categories", "category path"], version: 1 },
  { key: "ecom_subsegment", label: "E-comm sub-segment", type: "text", column: "ecom_subsegment", group: "classification", meaning: "Our e-commerce sub-segment (e.g. Beauty & Personal Care, Pet, Supplements & Nutrition).", freshnessDays: null, dateBasis: "observed", kind: "classification", headers: ["e-comm sub-segment", "ecomm sub-segment", "ecom sub-segment", "sub-segment", "subsegment"], version: 1 },
  { key: "target_subsegment", label: "Target sub-segment", type: "text", column: "target_subsegment", group: "classification", meaning: "TAM sheet's 'Target Sub-segment' value (a priority sub-segment flag/label). Kept verbatim.", freshnessDays: null, dateBasis: "observed", kind: "classification", headers: ["target sub-segment", "target subsegment"], version: 1 },
  { key: "category_proposed", label: "Category (AI-proposed, unaccepted)", type: "text", column: null, group: "classification", meaning: "A model-proposed category. Never shown as the account's category until a human accepts the mapping.", freshnessDays: null, dateBasis: "observed", kind: "classification", version: 1 },
  { key: "tam_source", label: "TAM source", type: "text", column: "tam_source", group: "classification", meaning: "Where the TAM sheet says the row came from.", freshnessDays: null, dateBasis: "observed", kind: "fact", headers: ["tam source", "list source", "source list"], version: 1 },

  // store
  { key: "platform", label: "E-comm platform", type: "text", column: "platform", group: "store", meaning: "Detected e-commerce platform (Shopify, WooCommerce, …). Absence from a provider is unknown, not 'not e-commerce'.", freshnessDays: 365, dateBasis: "observed", kind: "estimate", headers: ["e-comm platform", "ecomm platform", "platform"], version: 1 },
  { key: "store_created_date", label: "Store created date", type: "date", column: "store_created_date", group: "store", meaning: "Store Leads' store-created date (first seen by the provider). Store age filters are computed from this date.", freshnessDays: null, dateBasis: "event", kind: "estimate", headers: ["store created date", "store_created_date"], version: 1 },
  { key: "product_count", label: "Product count", type: "number", column: "product_count", group: "store", meaning: "Number of products listed.", freshnessDays: 180, dateBasis: "observed", kind: "estimate", headers: ["product count", "product_count"], version: 1 },
  { key: "revenue_range", label: "Annual revenue range", type: "text", column: "revenue_range", group: "firmographics", meaning: "Annual revenue band (USD) as reported by the source.", freshnessDays: 180, dateBasis: "observed", kind: "estimate", headers: ["annual revenue range", "revenue range"], version: 1 },
  { key: "revenue_annual_usd", label: "Estimated annual revenue (USD)", type: "number", column: "revenue_annual_usd", group: "firmographics", units: "USD per year (estimate)", meaning: "Estimated ANNUAL revenue in USD. Monthly figures are converted ×12 at import and recorded in the observation's method. Always an estimate.", freshnessDays: 180, dateBasis: "observed", kind: "estimate", headers: ["estimated annual revenue", "annual revenue", "estimated_annual_revenue"], version: 1 },

  // signals (rolling windows — never kept true forever)
  { key: "sig_new_leader", label: "New leader (3 mo)", type: "bool", column: "sig_new_leader", group: "signals", meaning: "A leader in a buyer team started in the last 3 months. Needs a dated start/announcement to count as 'dated'. Imported flags are 'reported by source as of import' and expire after 90 days.", freshnessDays: 90, dateBasis: "source_reported", windowDays: 90, kind: "fact", headers: ["new leader (3 mo)", "new leader", "new buyer leader"], version: 1 },
  { key: "sig_website_visit", label: "Website visit (12 mo)", type: "bool", column: "sig_website_visit", group: "signals", meaning: `First-party evidence the account visited the ${companyName()} website in the last 12 months. Traffic estimates can't establish this.`, freshnessDays: 365, dateBasis: "source_reported", windowDays: 365, kind: "fact", headers: ["website visit (12 mo)", "website visit"], version: 1 },
  { key: "sig_store_lt_3y", label: "Store < 3 years (as reported)", type: "bool", column: "sig_store_lt_3y", group: "signals", meaning: "The TAM sheet's own 'Store < 3 Years' flag, kept as reported. Use the store-age filter (computed from store_created_date) for other thresholds.", freshnessDays: 365, dateBasis: "source_reported", windowDays: 365, kind: "fact", headers: ["store < 3 years", "store <3 years", "store less than 3 years"], version: 1 },
  { key: "hit_any_signal", label: "Hit any signal", type: "bool", column: "hit_any_signal", group: "signals", meaning: "TAM sheet's roll-up: at least one signal hit when the sheet was built.", freshnessDays: 90, dateBasis: "source_reported", windowDays: 90, kind: "fact", headers: ["hit any signal"], version: 1 },
  { key: "signals_hit", label: "Signals hit", type: "json", column: "signals_hit", group: "signals", meaning: "List of signals the TAM sheet says the account hit.", freshnessDays: 90, dateBasis: "source_reported", kind: "fact", headers: ["signals hit"], version: 1 },
  { key: "signal_type", label: "Signal type", type: "text", column: "signal_type", group: "signals", meaning: "TAM sheet's signal type label (e.g. Intent).", freshnessDays: 90, dateBasis: "source_reported", kind: "fact", headers: ["signal type"], version: 1 },

  // international site evidence
  { key: "has_currency_selector", label: "Has currency selector", type: "bool", column: "has_currency_selector", group: "international", meaning: "A currency selector was seen on the site. Suggests international intent; does NOT prove cross-border sales.", freshnessDays: 180, dateBasis: "observed", kind: "estimate", headers: ["has currency selector"], version: 1 },
  { key: "currencies", label: "Currencies offered", type: "json", column: "currencies", group: "international", meaning: "Currency codes offered on the site.", freshnessDays: 180, dateBasis: "observed", kind: "estimate", headers: ["currencies offered", "currencies"], version: 1 },
  { key: "markets", label: "Localized markets", type: "json", column: null, group: "international", meaning: "Country markets the store localizes for (hreflang). Not proof of sales there.", freshnessDays: 180, dateBasis: "observed", kind: "estimate", version: 1 },
  { key: "website_checked", label: "Website checked", type: "text", column: "website_checked", group: "international", meaning: "TAM sheet's 'Website Checked' value (date or flag of the site scan that produced the site fields).", freshnessDays: null, dateBasis: "observed", kind: "fact", headers: ["website checked"], version: 1 },

  // SaaS site evidence
  { key: "has_pricing_page", label: "Has pricing page", type: "bool", column: "has_pricing_page", group: "saas", meaning: "Site has a pricing page.", freshnessDays: 180, dateBasis: "observed", kind: "estimate", headers: ["has pricing page"], version: 1 },
  { key: "has_signup_cta", label: "Has sign-up CTA", type: "bool", column: "has_signup_cta", group: "saas", meaning: "Site has a self-serve sign-up CTA.", freshnessDays: 180, dateBasis: "observed", kind: "estimate", headers: ["has sign-up cta", "has signup cta"], version: 1 },
  { key: "has_demo_cta", label: "Has demo CTA", type: "bool", column: "has_demo_cta", group: "saas", meaning: "Site has a book-a-demo CTA.", freshnessDays: 180, dateBasis: "observed", kind: "estimate", headers: ["has demo cta"], version: 1 },
  { key: "has_app_store_links", label: "Has app store links", type: "bool", column: "has_app_store_links", group: "saas", meaning: "Site links to iOS/Android app stores.", freshnessDays: 180, dateBasis: "observed", kind: "estimate", headers: ["has app store links"], version: 1 },

  // technology (competitor evidence) — one field per competitor, value = status
  ...COMPETITORS.map((c) => ({
    key: `tech_${c}`,
    label: `Uses ${COMPETITOR_LABEL[c]}`,
    type: "text" as const,
    column: null,
    group: "technology" as const,
    meaning: `Evidence the account uses ${COMPETITOR_LABEL[c]}. confirmed = seen in product/checkout code or first-party (a rep logged it on a HubSpot deal); likely = detected by a technology scan; unknown = not detected (a no-match is NOT proof of non-use); conflicting = sources disagree. A competitor mention on a page is not proof of use.`,
    allowedValues: ["confirmed", "likely", "unknown", "conflicting"],
    freshnessDays: 90,
    dateBasis: "observed" as const,
    kind: "estimate" as const,
    headers: [`uses ${c}`, `${c}`, ...(c.includes("_") ? [`uses ${c.replace("_", " ")}`] : [])],
    version: 1,
  })),
  { key: "tech_stack", label: "Detected tech stack", type: "json", column: null, group: "technology", meaning: "Raw list of technologies a scan detected (evidence for the tech_* fields).", freshnessDays: 90, dateBasis: "observed", kind: "estimate", version: 1 },

  // marketplace
  { key: "marketplace_amazon", label: "Amazon presence", type: "text", column: null, group: "marketplace", meaning: "verified = listing/brand store confirmed to be the same brand (URL kept); possible = search hit not yet verified; unknown = not checked/not found.", allowedValues: ["verified", "possible", "unknown"], freshnessDays: 90, dateBasis: "observed", kind: "estimate", version: 1 },

  // international (provider)
  { key: "international_score", label: "International expansion score", type: "number", column: null, group: "international", meaning: "Shopify analyzer's 0–100 score from hreflangs, currency switcher and country selector. A proxy, not proof of international sales.", freshnessDays: 180, dateBasis: "observed", kind: "estimate", version: 1 },

  // growth (young companies: revenue and headcount lag, so funding and growth stand in)
  { key: "latest_funding_stage", label: "Latest funding round", type: "text", column: "latest_funding_stage", group: "firmographics", meaning: "Most recent funding round (Seed, Series A, …) as reported by Apollo or a funding announcement.", freshnessDays: 180, dateBasis: "observed", kind: "estimate", version: 1 },
  { key: "latest_funding_date", label: "Latest funding date", type: "date", column: "latest_funding_date", group: "firmographics", meaning: "Date of the most recent funding round. A raise in the last 12 months counts toward the SaaS revenue floor in the Factors ICP gate.", freshnessDays: null, dateBasis: "event", kind: "estimate", version: 1 },
  { key: "total_funding_usd", label: "Total funding (USD)", type: "number", column: "total_funding_usd", group: "firmographics", units: "USD", meaning: "Total venture funding raised, per Apollo.", freshnessDays: 180, dateBasis: "observed", kind: "estimate", version: 1 },
  { key: "headcount_growth_6m", label: "Headcount growth (6 mo)", type: "number", column: "headcount_growth_6m", group: "firmographics", units: "fraction (0.25 = +25%)", meaning: "Change in headcount over the last 6 months (Apollo, LinkedIn-derived).", freshnessDays: 90, dateBasis: "observed", kind: "estimate", version: 1 },
  { key: "headcount_growth_12m", label: "Headcount growth (12 mo)", type: "number", column: "headcount_growth_12m", group: "firmographics", units: "fraction (0.25 = +25%)", meaning: "Change in headcount over the last 12 months (Apollo, LinkedIn-derived).", freshnessDays: 90, dateBasis: "observed", kind: "estimate", version: 1 },
  { key: "buyer_team_size", label: "Buyer team size", type: "number", column: "buyer_team_size", group: "firmographics", units: "people", meaning: "People in the buyer's teams (Apollo departmental headcount for clients/company.json buyer_departments, default marketing). 0–1 means no such team yet: a first hire is likely coming.", freshnessDays: 90, dateBasis: "observed", kind: "estimate", version: 1 },

  // CRM (optional, from a verified CRM export)
  { key: "crm_company_id", label: "HubSpot company ID", type: "text", column: "crm_company_id", group: "crm", meaning: "HubSpot company record ID, when matched.", freshnessDays: null, dateBasis: "observed", kind: "fact", headers: ["hubspot company id", "record id", "crm id"], version: 1 },
  { key: "crm_status", label: "CRM status", type: "text", column: "crm_status", group: "crm", meaning: "Lifecycle/ownership status in HubSpot at export time (customer, open deal, owned…).", freshnessDays: 30, dateBasis: "observed", kind: "fact", headers: ["crm status", "lifecycle stage"], version: 1 },

  // research (self-serve account requests; evidence only, no typed column)
  { key: "research_answer", label: "Research answer", type: "json", column: null, group: "research", meaning: "A teammate's question about this account and a web-grounded answer with its citations ({question, answer, citations}). Cited web text, not verified by a human.", freshnessDays: 90, dateBasis: "observed", kind: "estimate", version: 1 },
];

export const FIELD_BY_KEY = new Map(FIELDS.map((f) => [f.key, f]));
export const COLUMN_FIELDS = FIELDS.filter((f): f is FieldDef & { column: string } => !!f.column);

/** Source kinds and their base precedence (higher wins; ties → newer observation wins). */
export const SOURCE_PRECEDENCE = {
  manual: 100, //        a human correction — never overwritten by imports or providers
  curated_import: 60, // the cleaned TAM sheet
  provider: 50, //       a Graphed Tools enrichment run
  bulk_export: 40, //    raw Store Leads / Clay / other exports
  ai_proposed: 10, //    model suggestions awaiting acceptance
} as const;
export type SourceKind = keyof typeof SOURCE_PRECEDENCE;

/**
 * Documented precedence rule. Classification fields: curated beats provider (our
 * ontology is preserved). Estimate fields: curated and provider tie, so the newest
 * observation wins and stale estimates can be refreshed. Manual always wins.
 */
export function precedenceFor(kind: SourceKind, field: FieldDef): number {
  const base = SOURCE_PRECEDENCE[kind];
  if (kind === "curated_import" && field.kind === "estimate") return SOURCE_PRECEDENCE.provider;
  return base;
}
