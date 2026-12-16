import { sql, type Kysely } from "kysely";
import type { Graphed } from "@graphed-inc/sdk";
import type { Database } from "../db/types";
import { approveJob, markParsed, runAdhoc, writeObservations } from "./enrichment";
import { HIGH_INTENT, factorsSetting, linkAccounts } from "./factors";
import { ADAPTER_BY_KEY, apolloGrowthObservations, type ParsedObservation } from "./adapters";
import { normalizeDomain } from "./normalize";
import { fetchHomepage } from "./social";
import { lookupStore, type StoreInfo } from "./storeleads";
import { blockedDomains } from "./factors-lists";
import { hcf, hubspotSchema, loadHubspotFields, hf } from "./hubspot";

// ICP gate: which Factors visitors (and other prospect sources) not already in the TAM may be added to it,
// so irrelevant and non-ICP companies stay out.
//
// The bar: any country, revenue $1M–$1B, and a PROVEN segment —
// an online store (Store Leads) for e-commerce, a software company for SaaS. Factors' 6Signal
// industry label is never enough on its own.
//
//   0 noise      free     TLD / ISP / big-tech / competitor / own domains        → noise (final)
//   0 floor      free     2+ report rows, an app visit or a high-intent landing in 30 days, else stay pending
//   1 hubspot    free     customers, partners, vendors, competitors              → rejected
//   2 store      free     Store Leads: a store → e-commerce rules ($1M–$1B)
//   3 journey    free     the domain must have a Factors journey (else its Factors page is empty); scraper/internal → rejected
//   4 saas scan  free     not a store: the homepage must look like software (pricing/sign-up/demo + login/product words)
//   5 apollo     ~$0.009  SaaS only, when HubSpot can't answer: country, industry, size → SaaS rules
//
// Passing accounts are added to the TAM directly when app_settings.factors_auto_add is true (connected
// sources keep finding new accounts to prospect); otherwise they wait as tam_status = 'candidate'. Every decision is
// kept with its reason and evidence in factors_domains; automatic rejections are re-checked after
// 180 days, and all of them at once whenever GATE_RULES_VERSION goes up.

type DB = Kysely<Database>;

export const APOLLO_APPROVAL =
  "Standing approval: Apollo company lookups for Factors candidates, up to $20 per month (change APOLLO_MONTHLY_CAP_USD to move the cap).";
export const APOLLO_MONTHLY_CAP_USD = 20;
const APOLLO_USD = 0.0092; // apollo:organizations.enrich list price; no-match is free
const APOLLO_ADAPTER = "factors_apollo_org";
const HUBSPOT_SCHEMA = hubspotSchema();

const REVENUE_MIN = 1_000_000;
const REVENUE_MAX = 1_000_000_000;
const MAX_EMPLOYEES = 10_000; // only when there's no revenue figure
/** Bump whenever the rules below change: earlier automatic rejections and noise are re-checked once. */
export const GATE_RULES_VERSION = 7;
// SaaS revenue floor stand-ins (a recent raise or 15+ employees counts as the revenue floor): young companies' revenue data lags, so either one clears the $1M minimum.
const MIN_EMPLOYEES_FOR_FLOOR = 15;
const RECENT_RAISE_DAYS = 365;

// ---- stage 0: noise ---------------------------------------------------------------------


const NOISE_SUFFIXES = [".google.com", ".comcast.net", ".rr.com", ".charter.com", ".cox.net", ".amazonaws.com", ".verizon.net", ".onmicrosoft.com"];
// Education, government and non-profit TLDs, in any country. Country TLDs are fine: any HQ country qualifies.
const NOISE_TLD = /\.(edu|gov|mil|org|int|k12\.[a-z]{2}\.us)$|\.(ac|edu|gov|gc|gouv|govt|mil|org|sch|nhs)\.[a-z]{2}$/;

export function noiseReason(domain: string): string | null {
  if (blockedDomains().has(domain) || NOISE_SUFFIXES.some((s) => domain.endsWith(s))) return "ISP, big-tech, competitor or own domain";
  if (NOISE_TLD.test(domain)) return "education, government or non-profit domain";
  if (/(^|\.)(isd|usd|schools?|college|university|library|county|city|state)\./.test(domain)) return "school, library or government network";
  return null;
}

// ---- stage 4: SaaS homepage evidence ------------------------------------------------------

export function saasSignals(html: string, domain: string) {
  const h = html.toLowerCase();
  const root = domain.split(".")[0];
  const s = {
    pricing: /href=["'][^"']*\/pricing\b|>\s*pricing\s*</.test(h),
    signup: /sign ?up|start (your )?free|free trial|get started|create (an |your )?account|try (it )?(for )?free/.test(h),
    demo: /(book|request|schedule|get|see) a demo|talk to sales|contact sales/.test(h),
    login: /log ?in|sign ?in|href=["']https?:\/\/(app|dashboard|portal|my|console)\./.test(h) || h.includes(`app.${root}.`),
    productWords: ["platform", "software", "saas", " api", "integrations", "automat", "dashboard", "workflow", "analytics"].filter((w) => h.includes(w)).length,
    store: /cdn\.shopify\.com|add to cart|woocommerce|bigcommerce|\/cart\b/.test(h),
  };
  return { ...s, isSaas: !s.store && (s.pricing || s.signup || s.demo) && (s.login || s.productWords >= 2) };
}

// ---- stage 2: store evidence --------------------------------------------------------------------

// Hosted commerce platforms are always storefronts. Self-hosted ones (WooCommerce, Magento, custom)
// also run on non-retail sites — Guild Mortgage is a "214-product WooCommerce store" in Store Leads —
// so those need a Store Leads category and storefront markers on their own homepage.
// Website builders (Wix, Squarespace) host plenty of non-stores and Store Leads still gives them a
// traffic-based sales estimate — a World Cup host committee and restaurants came through as "$50M+
// stores" — so only commerce-first platforms count as stores outright.
const HOSTED_COMMERCE = /^(shopify|bigcommerce|ecwid|volusion|shift4shop|lightspeed|shopline|cafe24)$/i;
const NOT_STORE_PLATFORM = /bentobox|toast|popmenu|olo|sitecore|drupal|adobe experience|ghost|webflow/i;
const NOT_RETAIL_CATEGORY = /^\/(Finance|Real Estate|Law & Government|Jobs & Education|News|Reference|Travel|People & Society|Online Communities|Internet & Telecom|Business & Industrial\/(Business Services|Advertising))|Restaurants|Event|Medical Facilities|\/TV & Video|\/Radio/;
// Cart/checkout machinery, not "shop" links (plenty of non-stores link a merch page or say "shop now").
const STOREFRONT = /add[ -]to[ -](cart|bag|basket)|shopping[ -](cart|bag)|href=["'][^"']*\/(cart|checkout|basket)\b|cart-count|data-cart|snipcart|wix-?stores|squarespace-commerce|woocommerce-cart|ecwid/i;

export function storefrontSignals(html: string): boolean {
  return STOREFRONT.test(html);
}

// ---- stage 5: Apollo organization rules ------------------------------------------------------

const BAD_INDUSTRY = /accounting|staffing|recruit|marketing (and|&) advertising|management consult|education|government|non-?profit|philanthropy|religious|hospital|health care provider|banking|insurance|law practice|legal services|real estate|construction|civic|military|libraries|primary\/secondary/;
const SAAS_INDUSTRY = /software|information technology|internet|computer|saas|financial services|e-?learning|telecommunications/;
// A homepage with pricing and a log-in isn't enough on its own (newspapers, clinics have both): the
// company must also be software by industry or by its own keywords.
const SAAS_KEYWORDS = /\b(saas|software|platform|api|cloud-based|b2b software|automation software)\b/;
// Service firms (accountants, agencies, consultants) without a pricing page sell services to the TAM rather than
// buy for themselves: a partner motion, not an account.
const PARTNER_WORDS = /\b(cpa firm|bookkeeping (firm|services)|accounting firm|marketing agency|digital agency|advertising agency|consulting firm|fractional (cfo|cmo))\b/;

// ---- helpers ------------------------------------------------------------------------------------

function revenueBand(usd: number | null): string | null {
  if (usd === null) return null;
  for (const [max, label] of [[5e6, "1M-5M"], [1e7, "5M-10M"], [2.5e7, "10M-25M"], [7.5e7, "25M-75M"], [2e8, "75M-200M"], [5e8, "200M-500M"], [1e9 + 1, "500M-1B"]] as const) if (usd < max) return label;
  return null;
}

function employeeBand(n: number | null): string | null {
  if (n === null || !(n > 0)) return null;
  for (const [max, label] of [[10, "1-10"], [50, "11-50"], [200, "51-200"], [500, "201-500"], [1000, "501-1,000"], [5000, "1,001-5,000"], [10000, "5,001-10,000"]] as const) if (n <= max) return label;
  return "10,001+";
}

const REGION = new Intl.DisplayNames(["en"], { type: "region" });
/** "US" / "usa" / "United States" → "United States" (the TAM's spelling); unknown codes pass through. */
function country(raw: string | null | undefined): string | null {
  const v = (raw ?? "").trim();
  if (!v) return null;
  const code = v.toUpperCase() === "USA" ? "US" : v.toUpperCase();
  if (/^[A-Z]{2}$/.test(code)) {
    try { return REGION.of(code) ?? v; } catch { return v; }
  }
  return v.replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export type Decision = { status: "candidate" | "rejected" | "noise" | "pending"; reason: string; segment?: "ecommerce" | "saas"; evidence?: Record<string, unknown> };

/** Where a source keeps its gate decisions and how its accounts are labelled in the TAM. */
export interface GateTarget {
  table: "factors_domains" | "prospect_candidates";
  /** accounts.tam_source for companies this source adds */
  tamSource: string;
  /** paid Apollo lookups for this source, or null to never spend (the company must prove itself with free data) */
  apollo: { adapter: string; adapters: string[]; monthlyCapUsd: number; approval: string } | null;
  /** extra proof of scale for stores this source finds (country + traffic or following), or none */
  store?: StoreRules;
  /**
   * Revenue / employee / visit size floors don't apply: the company already had a real sales conversation with us
   * (a real sales conversation is evidence of fit). Hard rejections
   * (customers, partners, vendors, competitors, service firms, finance / real-estate, blocked domains) and the need for a
   * proven segment still apply.
   */
  sizeFloorWaived?: boolean;
}

/**
 * A store's revenue estimate alone isn't enough: Store Leads derives it from traffic, so the low end
 * is noise. The store must be in `countries` and show `minVisits` a month or `minFollowers` on any
 * network. Instagram counts are bought (instagram_profile tool) only when the free checks fail.
 */
export interface StoreRules {
  countries: string[];
  minVisits: number;
  minFollowers: number;
  instagram: { adapter: string; adapters: string[]; monthlyCapUsd: number; approval: string } | null;
}

export const FACTORS_TARGET: GateTarget = {
  table: "factors_domains",
  tamSource: "Factors website visit",
  apollo: { adapter: APOLLO_ADAPTER, adapters: [APOLLO_ADAPTER], monthlyCapUsd: APOLLO_MONTHLY_CAP_USD, approval: APOLLO_APPROVAL },
};

async function decide(db: DB, target: GateTarget, domain: string, d: Decision, newAccount?: { name: string | null; observations: ParsedObservation[] }) {
  let accountId: string | null = null;
  const autoAdd = d.status === "candidate" && (await factorsSetting(db, "factors_auto_add", false)) === true;
  if (d.status === "candidate" && newAccount) {
    accountId = await upsertCandidate(db, target, domain, newAccount.observations, autoAdd ? "active" : "candidate");
    if (autoAdd) d = { ...d, reason: `${d.reason} (auto-added)` };
  }
  const set = {
    gate_status: autoAdd ? "approved" : d.status,
    gate_reason: d.reason,
    gate_segment: d.segment ?? null,
    gate_evidence: JSON.stringify(d.evidence ?? {}),
    gate_checked_at: new Date(),
    ...(accountId ? { account_id: accountId } : {}),
  };
  if (target.table === "factors_domains") await db.updateTable("factors_domains").set({ ...set, updated_at: new Date() }).where("domain", "=", domain).execute();
  else await db.updateTable("prospect_candidates").set(set).where("domain", "=", domain).execute();
}

const realDecide = decide;

/** Creates (or revives) the account for a gate pass and writes its evidence as observations. */
async function upsertCandidate(db: DB, target: GateTarget, domain: string, observations: ParsedObservation[], status: "candidate" | "active" | "rejected"): Promise<string> {
  const existing = await db.selectFrom("accounts").select(["id", "tam_status"]).where("domain", "=", domain).executeTakeFirst();
  const id = existing
    ? existing.id
    : (await db.insertInto("accounts").values({ domain, tam_status: status } as never).returning("id").executeTakeFirstOrThrow()).id;
  // An alias (a subdomain rolled up into its brand) keeps its status: the brand account is the one in the TAM.
  if (existing && existing.tam_status !== "active" && existing.tam_status !== "alias") await db.updateTable("accounts").set({ tam_status: status } as never).where("id", "=", id).execute();
  const obs = status === "rejected" ? observations : [...observations, { field: "tam_source", value: target.tamSource, confidence: "confirmed" as const, method: "Factors ICP gate" }];
  if (obs.length) await writeObservations(db, null, id, "factors_gate", { observations: obs });
  return id;
}

// ---- the gate -------------------------------------------------------------------------------------

export interface GateReport { noise: number; waiting: number; rejected: number; candidates: number; apolloCalls: number; apolloUsd: number; igCalls?: number; igUsd?: number; notes: string[] }

export const newGateReport = (): GateReport => ({ noise: 0, waiting: 0, rejected: 0, candidates: 0, apolloCalls: 0, apolloUsd: 0, igCalls: 0, igUsd: 0, notes: [] });

/** Resets earlier automatic rejections once per rules version, and every 180 days. Reviewer removals are final. */
export async function recheckRejections(db: DB, table: GateTarget["table"], report: GateReport): Promise<void> {
  const key = table === "factors_domains" ? "factors_gate_rules_version" : "prospect_gate_rules_version";
  if (Number(await factorsSetting(db, key, 1)) < GATE_RULES_VERSION) {
    const r = await sql`update ${sql.table(table)} f set gate_status = 'pending'
      where gate_status in ('rejected', 'noise') and coalesce(gate_reason, '') not like 'rejected by %'
        and not exists (select 1 from accounts a where a.id = f.account_id and a.tam_status <> 'rejected')`.execute(db);
    report.notes.push(`gate rules v${GATE_RULES_VERSION}: re-checking ${r.numAffectedRows ?? 0} earlier automatic rejections in ${table}`);
    await db.insertInto("app_settings").values({ key, value: JSON.stringify(GATE_RULES_VERSION) }).onConflict((oc) => oc.column("key").doUpdateSet({ value: JSON.stringify(GATE_RULES_VERSION), updated_at: new Date() })).execute();
  }
  await sql`update ${sql.table(table)} f set gate_status = 'pending'
    where gate_status = 'rejected' and gate_checked_at < now() - interval '180 days' and coalesce(gate_reason, '') not like 'rejected by %'
      and not exists (select 1 from accounts a where a.id = f.account_id and a.tam_status <> 'rejected')`.execute(db);
}

/** Domain-level noise check shared by every source. */
export function domainNoise(domain: string): string | null {
  const n = normalizeDomain(domain);
  return !n.ok ? "invalid domain" : n.hosted ? "hosted storefront subdomain" : noiseReason(domain);
}

export interface QualifyContext {
  db: DB;
  graphed: Graphed;
  target: GateTarget;
  report: GateReport;
  /** HubSpot firmographics for the batch (free, one warehouse query) */
  crm: Map<string, HubspotFirmo>;
  /** lazily created enrichment job holding this run's Apollo cap */
  apolloJob?: string | null;
  /** same, for the store rules' Instagram cap */
  igJob?: string | null;
  /** dry run: decisions land here and nothing is written (the target must have no Apollo budget) */
  dry?: Map<string, Decision>;
}

/**
 * Stages 1, 2, 4 and 5 for one domain (HubSpot exclusions → store → SaaS), writing the decision.
 * `extra.store` skips the Store Leads lookup when the source already has the store record;
 * `extra.org` is an Apollo organization the source already bought. Returns "stop" when the
 * Apollo budget is exhausted for this run.
 */
export async function qualify(ctx: QualifyContext, domain: string, extra: { evidence?: Record<string, unknown>; store?: StoreInfo; org?: Record<string, unknown> } = {}): Promise<"decided" | "waiting" | "stop"> {
  const { db, target, report } = ctx;
  const decide: typeof realDecide = ctx.dry ? async (_db, _target, domain, d) => { ctx.dry!.set(domain, d); } : realDecide;
  const ev = extra.evidence ?? {};
  const hs = ctx.crm.get(domain);
  if (hs?.excluded) { await decide(db, target, domain, { status: "rejected", reason: hs.excluded, evidence: { ...ev, hubspot: hs } }); report.rejected++; return "decided"; }

  // 2 — Store Leads
  let store: StoreInfo | null = extra.store ?? null;
  if (!store) {
    const r = await lookupStore(domain);
    if ("error" in r) { report.notes.push(`${domain}: Store Leads ${r.error}`); report.waiting++; return "waiting"; }
    if (r.found) store = r.store;
  } else if (target.store && store.visits === undefined && target.store.countries.includes(store.countryCode?.toUpperCase() ?? "")) {
    // Collected before visits/socials were stored: refresh (subscription, free).
    const r = await lookupStore(domain);
    if ("error" in r) { report.notes.push(`${domain}: Store Leads ${r.error}`); report.waiting++; return "waiting"; }
    if (r.found) store = r.store;
  }
  if (store && store.platform && !/thinkific|teachable|kajabi|podia/i.test(store.platform)) {
    let d = ecomDecision(store, hs, target.sizeFloorWaived);
    const scaleObs: ParsedObservation[] = [];
    if (d.status === "candidate" && target.store) {
      const sc = await storeScale(ctx, domain, store, target.store);
      if (sc === "waiting") { report.waiting++; return "waiting"; }
      d = sc.ok ? { ...d, reason: `${d.reason} · ${sc.text}` } : { ...d, status: "rejected", reason: sc.text };
      d = { ...d, evidence: { ...d.evidence, scale: sc.scale } };
      scaleObs.push(...sc.observations);
    }
    if (d.status === "candidate" && NOT_STORE_PLATFORM.test(store.platform)) d = { ...d, status: "rejected", reason: `${store.platform} is a restaurant / content platform, not a store` };
    if (d.status === "candidate" && !HOSTED_COMMERCE.test(store.platform)) {
      const page = await fetchHomepage(domain);
      if (!store.categories.length) d = { ...d, status: "rejected", reason: `self-hosted ${store.platform} site with no Store Leads category — not clearly a store` };
      else if (page.ok && !storefrontSignals(page.html)) d = { ...d, status: "rejected", reason: `self-hosted ${store.platform} site without cart/checkout on its homepage — not clearly a store` };
    }
    if (d.status === "candidate") {
      await decide(db, target, domain, { ...d, evidence: { ...d.evidence, ...ev } }, { name: store.name, observations: [...ecomObservations(store, hs), ...scaleObs] });
      report.candidates++;
    } else { await decide(db, target, domain, { ...d, evidence: { ...d.evidence, ...ev } }); report.rejected++; }
    return "decided";
  }

  // 4 — SaaS homepage evidence (free). A homepage we can't read (timeout, bot wall) isn't evidence
  // either way: the company then has to show a software industry in HubSpot or Apollo instead.
  const page = await fetchHomepage(domain);
  const sig = page.ok ? saasSignals(page.html, domain) : null;
  const hsSegmentSaas = !!target.sizeFloorWaived && /saas/i.test(hs?.segment ?? "") && !/ecommerce/i.test(hs?.segment ?? "");
  const hsSaas = (!!hs?.industry && SAAS_INDUSTRY.test(hs.industry.toLowerCase())) || hsSegmentSaas;
  if (sig && !sig.isSaas && !hsSaas && !extra.org) {
    await decide(db, target, domain, { status: "rejected", reason: sig.store ? "looks like a store but Store Leads has no record of it" : "not a store and not a software company (homepage)", evidence: { ...ev, homepage: sig } }); report.rejected++; return "decided";
  }
  if (page.ok && sig && PARTNER_WORDS.test(page.html.toLowerCase().slice(0, 200_000)) && !sig.pricing) {
    await decide(db, target, domain, { status: "rejected", reason: "agency / accounting / consulting firm (partner motion, not TAM)", evidence: { ...ev, homepage: sig } }); report.rejected++; return "decided";
  }

  // 5 — firmographics: an Apollo record the source already has, HubSpot when it already calls the
  // company software (free), else Apollo when this source has a budget.
  let firmo: Firmo | null = extra.org ? orgFirmo(extra.org) : null;
  if (!firmo && hs && (hs.revenue || hs.employees) && hs.industry && SAAS_INDUSTRY.test(hs.industry)) firmo = { source: "hubspot", ...hs };
  // Sales-call companies: HubSpot calling it software (industry or business segment) is enough, whatever its size data says.
  if (!firmo && hs && target.sizeFloorWaived && hsSaas) firmo = { source: "hubspot", ...hs, industry: hs.industry && SAAS_INDUSTRY.test(hs.industry) ? hs.industry : "software (HubSpot business segment)" };
  if (!firmo) {
    if (!target.apollo) {
      await decide(db, target, domain, { status: "rejected", reason: target.sizeFloorWaived
          ? `no segment: not a Store Leads store and not shown to be software (HubSpot industry ${hs?.industry ?? "unknown"}, business segment ${hs?.segment ?? "unknown"}; this source makes no paid lookups)`
          : `not verified as software (HubSpot industry ${hs?.industry ?? "unknown"}; this source makes no paid lookups)`, evidence: { ...ev, homepage: sig } }); report.rejected++; return "decided";
    }
    if (ctx.apolloJob === undefined) ctx.apolloJob = await apolloJobForRun(db, target.apollo);
    if (!ctx.apolloJob) { report.waiting++; report.notes.push(`Apollo allowance for ${target.tamSource} used up this month`); return "stop"; }
    const accountId = await upsertCandidate(db, target, domain, [], "rejected"); // provider runs need an account row; hidden until it passes
    const r = await runAdhoc(db, ctx.graphed.tools, ctx.apolloJob, { accountId, adapter: target.apollo.adapter, toolId: "apollo:organizations.enrich", estUsd: APOLLO_USD, maxUsd: APOLLO_USD, freshnessDays: 180, input: { domain } });
    if (r.status === "blocked") { report.waiting++; report.notes.push(`Apollo blocked: ${r.reason}`); return "stop"; }
    if (r.status === "failed") { report.waiting++; report.notes.push(`${domain}: Apollo ${r.reason}`); return "waiting"; }
    if (r.status === "fresh") { report.apolloCalls++; report.apolloUsd += r.billedUsd ?? APOLLO_USD; }
    if (r.status !== "fresh" && r.status !== "cached") return "waiting";
    const org = apolloOrgRecord(r.result);
    await markParsed(db, r.runId, { answered: [], observations: 0, notes: [org ? "organization found" : "no organization"] });
    if (target.table === "factors_domains") await db.updateTable("factors_domains").set({ account_id: accountId }).where("domain", "=", domain).execute();
    else await db.updateTable("prospect_candidates").set({ account_id: accountId }).where("domain", "=", domain).execute();
    if (!org) { await decide(db, target, domain, { status: "rejected", reason: "Apollo has no record of the company (can't verify size or HQ)", evidence: { ...ev, homepage: sig } }); report.rejected++; return "decided"; }
    firmo = orgFirmo(org);
  }
  if (!sig && !SAAS_INDUSTRY.test((firmo.industry ?? "").toLowerCase()) && !SAAS_KEYWORDS.test((firmo.keywords ?? "").toLowerCase())) {
    await decide(db, target, domain, { status: "rejected", reason: `homepage unreadable (${!page.ok ? page.detail : ""}) and ${firmo.source} industry isn't software (${firmo.industry ?? "none"})`, evidence: { ...ev, firmographics: firmo } }); report.rejected++; return "decided";
  }
  const d = saasDecision(firmo, target.sizeFloorWaived);
  const evidence = { ...d.evidence, ...ev, homepage: sig ?? { unreadable: !page.ok ? page.detail : null } };
  if (d.status === "candidate") {
    await decide(db, target, domain, { ...d, evidence }, { name: firmo.name, observations: saasObservations(firmo) });
    report.candidates++;
  } else {
    await decide(db, target, domain, { ...d, evidence });
    report.rejected++;
  }
  return "decided";
}

/**
 * The Factors gate: pending visiting domains that pass noise, the engagement floor, and the
 * Factors journey checks go through qualify().
 */
export async function runGate(db: DB, graphed: Graphed, opts: { log?: (m: string) => void; maxStoreLookups?: number } = {}): Promise<GateReport> {
  const log = opts.log ?? (() => {});
  const report = newGateReport();
  const target = FACTORS_TARGET;
  await linkAccounts(db);
  await recheckRejections(db, "factors_domains", report);

  // Pending = not in the TAM. A domain may already own a hidden 'rejected' account row from an earlier Apollo check.
  const pending = await sql<{ domain: string }>`
    select f.domain from factors_domains f left join accounts a on a.id = f.account_id
    where f.gate_status = 'pending' and (f.account_id is null or a.tam_status = 'rejected')`.execute(db).then((r) => r.rows);

  // 0 — noise
  const live: string[] = [];
  for (const { domain } of pending) {
    const why = domainNoise(domain);
    if (why) { await decide(db, target, domain, { status: "noise", reason: why }); report.noise++; } else live.push(domain);
  }
  if (!live.length) return report;

  // 0 — engagement floor from the report (30 days)
  const high = sql.join(HIGH_INTENT.map((c) => sql`${c}`));
  const floor = await sql<{ domain: string; web_rows: number; app_rows: number; hi_rows: number; days: number }>`
    select domain,
      count(*) filter (where surface = 'web')::int as web_rows,
      count(*) filter (where surface = 'app')::int as app_rows,
      count(*) filter (where page_class in (${high}))::int as hi_rows,
      count(distinct day)::int as days
    from factors_report_rows where domain = any(${live}::text[]) and day > current_date - 30
    group by domain`.execute(db);
  const engaged = floor.rows.filter((r) => r.web_rows >= 2 || r.app_rows > 0 || r.hi_rows > 0 || r.days >= 2).map((r) => r.domain);
  report.waiting += live.length - engaged.length;
  if (!engaged.length) return report;

  // 1 — HubSpot (free): exclusions + firmographics
  const ctx: QualifyContext = { db, graphed, target, report, crm: await hubspotFirmographics(graphed, engaged) };
  const state = await db.selectFrom("factors_domains").select(["domain", "journey_status", "journey_checked_at", "quality", "web_sessions_90d", "app_sessions_30d", "forms_90d", "last_high_intent_at", "web_seconds_30d"]).where("domain", "in", engaged).execute();
  const byDomain = new Map(state.map((s) => [s.domain, s]));
  let storeLookups = 0;

  for (const domain of engaged) {
    // 3 — journey must exist and be clean (synced by the daily job before the gate runs)
    const st = byDomain.get(domain);
    if (!st?.journey_status) { report.waiting++; continue; } // not fetched yet
    if (st.journey_status === "none") {
      // Factors often builds the account journey a little later; give it a week.
      const age = st.journey_checked_at ? Date.now() - new Date(st.journey_checked_at as unknown as string).getTime() : 0;
      if (age < 7 * 86400000) { report.waiting++; continue; }
      await decide(db, target, domain, { status: "rejected", reason: "no Factors account journey (its Factors page would be empty)" }); report.rejected++; continue;
    }
    if (st.journey_status === "error") { report.waiting++; continue; }
    if (st.quality !== "ok") { await decide(db, target, domain, { status: "rejected", reason: st.quality === "scraper" ? "scraper/bot traffic" : "internal traffic" }); report.rejected++; continue; }
    const realVisit = (st.web_sessions_90d ?? 0) >= 2 || (st.app_sessions_30d ?? 0) > 0 || (st.forms_90d ?? 0) > 0 || st.last_high_intent_at !== null || Number(st.web_seconds_30d) >= 45;
    if (!realVisit) { report.waiting++; continue; }
    const visit = { web_sessions_90d: st.web_sessions_90d, app_sessions_30d: st.app_sessions_30d, forms_90d: st.forms_90d, last_high_intent_at: st.last_high_intent_at };

    if (opts.maxStoreLookups !== undefined && storeLookups >= opts.maxStoreLookups) { report.waiting++; continue; }
    storeLookups++;
    if ((await qualify(ctx, domain, { evidence: { visit } })) === "stop") break;
  }
  log(`gate: ${report.candidates} candidates, ${report.rejected} rejected, ${report.noise} noise, ${report.waiting} waiting`);
  return report;
}

// ---- e-commerce rules -------------------------------------------------------------------------

const IG_HANDLE = /instagram\.com\/([A-Za-z0-9_.]{1,30})\/?(?:[?#].*)?$/i;
const SOCIAL_LABEL: Record<string, string> = { instagram: "Instagram", tiktok: "TikTok", youtube: "YouTube", pinterest: "Pinterest", twitter: "X", facebook: "Facebook" };
const k = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}K` : String(n));

export type StoreScale = { visits: number | null; followers: Record<string, number>; passed_by: "visits" | "followers" | "instagram" | null };

/** The store's Instagram handle: the one that looks most like the brand when it links several. */
function instagramHandle(store: StoreInfo): string | null {
  const root = store.domain.split(".")[0].replace(/[^a-z0-9]/g, "");
  const handles = (store.socials ?? []).filter((x) => x.type === "instagram").map((x) => IG_HANDLE.exec(x.url)?.[1]?.toLowerCase()).filter((h): h is string => !!h && !["p", "reel", "explore", "stories"].includes(h));
  const alike = (h: string) => { const n = h.replace(/[^a-z0-9]/g, ""); return n.includes(root) || root.includes(n) ? 1 : 0; };
  return handles.sort((a, b) => alike(b) - alike(a))[0] ?? null;
}

/**
 * The store rules for one store (country, then visits, then free follower counts, then a bought
 * Instagram count). "waiting" = the Instagram allowance or a lookup is blocked; decide later.
 */
export async function storeScale(ctx: QualifyContext, domain: string, store: StoreInfo, rules: StoreRules): Promise<{ ok: boolean; text: string; scale: StoreScale; observations: ParsedObservation[] } | "waiting"> {
  const cc = store.countryCode?.toUpperCase() ?? null;
  const visits = store.visits ?? null;
  const followers: Record<string, number> = {};
  for (const x of store.socials ?? []) if (x.followers !== null) followers[x.type] = Math.max(followers[x.type] ?? 0, x.followers);
  const scale: StoreScale = { visits, followers, passed_by: null };
  const pass = (by: StoreScale["passed_by"], text: string, observations: ParsedObservation[] = []) => ({ ok: true, text, scale: { ...scale, passed_by: by }, observations });
  if (!cc || !rules.countries.includes(cc)) return { ok: false, text: `store outside ${rules.countries.join("/")} (${country(cc) ?? "country unknown"})`, scale, observations: [] };
  if (visits !== null && visits >= rules.minVisits) return pass("visits", `${k(visits)} visits/mo`);
  const best = Object.entries(followers).sort((a, b) => b[1] - a[1])[0];
  if (best && best[1] >= rules.minFollowers) return pass("followers", `${k(best[1])} ${SOCIAL_LABEL[best[0]] ?? best[0]} followers`);

  const handle = instagramHandle(store);
  if (handle && rules.instagram) {
    const adapter = ADAPTER_BY_KEY.get("instagram_profile")!;
    if (ctx.igJob === undefined) ctx.igJob = await apolloJobForRun(ctx.db, rules.instagram);
    if (!ctx.igJob) {
      if (!ctx.report.notes.includes("Instagram allowance for stores used up this month")) ctx.report.notes.push("Instagram allowance for stores used up this month");
      return "waiting";
    }
    const r = await runAdhoc(ctx.db, ctx.graphed.tools, ctx.igJob, { accountId: null, adapter: rules.instagram.adapter, toolId: adapter.toolId, estUsd: adapter.unitUsd, maxUsd: adapter.maxUsd, freshnessDays: 90, input: { handle, trim: true } });
    if (r.status === "blocked") { ctx.igJob = null; ctx.report.notes.push(`Instagram lookups blocked: ${r.reason}`); return "waiting"; }
    if (r.status === "fresh" || r.status === "cached") {
      // A full profile is ~220 KB; keep the compact summary, as the backfill does.
      const slim = (r.result as { user?: unknown })?.user !== undefined ? r.result : adapter.compact!(r.result);
      const parsed = adapter.parse(slim, { instagram_url: `https://www.instagram.com/${handle}` } as never);
      if (r.status === "fresh") {
        ctx.report.igCalls = (ctx.report.igCalls ?? 0) + 1;
        ctx.report.igUsd = (ctx.report.igUsd ?? 0) + (r.billedUsd ?? adapter.unitUsd);
        await ctx.db.updateTable("provider_runs").set({ result: JSON.stringify(slim) }).where("id", "=", r.runId).execute();
        await markParsed(ctx.db, r.runId, { answered: parsed.answered, observations: 0, notes: parsed.notes });
      }
      const ig = parsed.observations.find((o) => o.field === "instagram_followers");
      if (ig) {
        followers.instagram = Number(ig.value);
        const observations: ParsedObservation[] = [{ field: "instagram_url", value: `https://www.instagram.com/${handle}`, confidence: "likely", method: "Store Leads contact_info" }, ig];
        if (followers.instagram >= rules.minFollowers) return pass("instagram", `${k(followers.instagram)} Instagram followers`, observations);
      }
    }
    // failed = profile unavailable / age-restricted (unbilled): no count, so the store falls to the floor below.
  }
  const counts = Object.entries(followers).sort((a, b) => b[1] - a[1]).map(([t, n]) => `${SOCIAL_LABEL[t] ?? t} ${k(n)}`);
  const est = store.annualUsd ? `est. $${(store.annualUsd / 1e6).toFixed(1)}M/yr` : "the sales estimate";
  return { ok: false, text: `too small to trust ${est}: ${visits === null ? "visits unknown" : `${k(visits)} visits/mo`}, ${counts.length ? `top following ${counts[0]}` : "no follower counts"} (needs ${k(rules.minVisits)} visits or ${k(rules.minFollowers)} followers)`, scale, observations: [] };
}

function ecomDecision(s: StoreInfo, hs: HubspotFirmo | undefined, waive = false): Decision {
  const evidence = { store: { platform: s.platform, annualUsd: s.annualUsd, country: s.countryCode, region: s.region, state: s.state, categories: s.categories.slice(0, 3) } };
  const c = country(s.countryCode) ?? country(hs?.country);
  if (s.categories.some((x) => NOT_RETAIL_CATEGORY.test(x))) return { status: "rejected", reason: `not retail: Store Leads category ${s.categories[0]}`, segment: "ecommerce", evidence };
  if (hs?.industry && (BAD_INDUSTRY.test(hs.industry) || /financial|mortgage|lending|credit union|medical practice|clinic/.test(hs.industry))) return { status: "rejected", reason: `not retail: HubSpot industry ${hs.industry}`, segment: "ecommerce", evidence };
  if (s.state && s.state !== "Active") return { status: "rejected", reason: `store is ${s.state.toLowerCase()} in Store Leads`, segment: "ecommerce", evidence };
  if (waive) {
    const est = s.annualUsd !== null ? `est. $${(s.annualUsd / 1e6).toFixed(1)}M/yr` : "no sales estimate";
    return { status: "candidate", reason: `online store, ${c ?? "country unknown"}, ${est} on ${s.platform} (size floor waived: had a sales call)`, segment: "ecommerce", evidence };
  }
  if (s.annualUsd === null) return { status: "rejected", reason: "store revenue unknown", segment: "ecommerce", evidence };
  if (s.annualUsd < REVENUE_MIN) return { status: "rejected", reason: `store under $1M/yr (est. $${Math.round(s.annualUsd / 1000)}K)`, segment: "ecommerce", evidence };
  if (s.annualUsd > REVENUE_MAX) return { status: "rejected", reason: "store over $1B/yr", segment: "ecommerce", evidence };
  return { status: "candidate", reason: `online store, ${c ?? "country unknown"}, est. $${(s.annualUsd / 1e6).toFixed(1)}M/yr on ${s.platform}`, segment: "ecommerce", evidence };
}

function ecomObservations(s: StoreInfo, hs: HubspotFirmo | undefined): ParsedObservation[] {
  const m = "Store Leads (via Factors ICP gate)";
  const obs: ParsedObservation[] = [{ field: "tam_segment", value: "ecommerce", confidence: "likely", method: `${m}; store found` }];
  if (s.name) obs.push({ field: "name", value: s.name, confidence: "likely", method: m });
  if (s.platform) obs.push({ field: "platform", value: s.platform[0].toUpperCase() + s.platform.slice(1), confidence: "likely", method: m });
  if (s.annualUsd !== null) {
    obs.push({ field: "revenue_annual_usd", value: s.annualUsd, confidence: "estimate", method: `${m}; estimated_sales ×12` });
    const band = revenueBand(s.annualUsd);
    if (band) obs.push({ field: "revenue_range", value: band, confidence: "estimate", method: m });
  }
  const c = country(s.countryCode);
  if (c) obs.push({ field: "hq_country", value: c, confidence: "likely", method: m });
  if (s.region) obs.push({ field: "hq_state", value: s.region, confidence: "likely", method: m });
  if (s.categories[0]) obs.push({ field: "industry", value: s.categories[0].replace(/^\//, "").replace(/\//g, " / "), confidence: "likely", method: m });
  const emp = employeeBand(s.employees);
  if (emp) obs.push({ field: "employee_range", value: emp, confidence: "estimate", method: m });
  if (hs?.id) obs.push({ field: "crm_company_id", value: hs.id, confidence: "confirmed", method: "HubSpot company via warehouse" });
  return obs;
}

// ---- SaaS rules --------------------------------------------------------------------------------

type Firmo = {
  source: "hubspot" | "apollo";
  id?: string | null;
  name: string | null;
  country: string | null;
  state: string | null;
  industry: string | null;
  employees: number | null;
  revenue: number | null;
  linkedin?: string | null;
  keywords?: string;
  fundingDate?: string | null;
  fundingStage?: string | null;
  /** the Apollo organization, for funding/growth observations */
  raw?: Record<string, unknown>;
};

function saasDecision(f: Firmo, waive = false): Decision {
  const evidence = { firmographics: f };
  const ind = (f.industry ?? "").toLowerCase();
  const c = country(f.country);
  if (BAD_INDUSTRY.test(ind) || PARTNER_WORDS.test(`${ind} ${f.keywords ?? ""}`)) return { status: "rejected", reason: `not SaaS: ${f.industry} (${f.source})`, segment: "saas", evidence };
  if (!SAAS_INDUSTRY.test(ind) && !SAAS_KEYWORDS.test((f.keywords ?? "").toLowerCase())) return { status: "rejected", reason: `not SaaS: ${f.industry ?? "no industry"} (${f.source})`, segment: "saas", evidence };
  if (waive) {
    const size = f.revenue !== null ? `$${(f.revenue / 1e6).toFixed(1)}M revenue` : f.employees ? `${f.employees} employees` : "size not checked";
    return { status: "candidate", reason: `software company, ${c ?? "country unknown"}, ${size} (${f.source}; size floor waived: had a sales call)`, segment: "saas", evidence };
  }
  if (f.revenue === null && f.employees !== null && f.employees > MAX_EMPLOYEES) return { status: "rejected", reason: `over ${MAX_EMPLOYEES.toLocaleString()} employees and no revenue figure (${f.source})`, segment: "saas", evidence };
  if (f.revenue !== null && f.revenue > REVENUE_MAX) return { status: "rejected", reason: `revenue over $1B (${f.source})`, segment: "saas", evidence };
  const raisedRecently = !!f.fundingDate && Date.now() - Date.parse(f.fundingDate) < RECENT_RAISE_DAYS * 86400000;
  const bigEnough = (f.employees ?? 0) >= MIN_EMPLOYEES_FOR_FLOOR;
  if ((f.revenue === null || f.revenue < REVENUE_MIN) && !raisedRecently && !bigEnough) {
    return { status: "rejected", reason: `under the floor: ${f.revenue !== null ? "revenue under $1M" : "no revenue figure"}, ${f.employees ?? "unknown"} employees, no raise in 12 months (${f.source})`, segment: "saas", evidence };
  }
  const size = f.revenue !== null && f.revenue >= REVENUE_MIN ? `$${(f.revenue / 1e6).toFixed(1)}M revenue`
    : raisedRecently ? `raised ${f.fundingStage ?? "a round"} ${f.fundingDate!.slice(0, 7)}${f.employees ? `, ${f.employees} employees` : ""}`
    : `${f.employees} employees`;
  return { status: "candidate", reason: `software company, ${c ?? "country unknown"}, ${size} (${f.source})`, segment: "saas", evidence };
}

function saasObservations(f: Firmo): ParsedObservation[] {
  const m = f.source === "apollo" ? "Apollo organization enrich (via Factors ICP gate)" : "HubSpot company via warehouse (via Factors ICP gate)";
  const kind = f.source === "apollo" ? "estimate" : "reported";
  const obs: ParsedObservation[] = [{ field: "tam_segment", value: "saas", confidence: "likely", method: `${m}; software company` }];
  if (f.name) obs.push({ field: "name", value: f.name, confidence: "likely", method: m });
  const c = country(f.country);
  if (c) obs.push({ field: "hq_country", value: c, confidence: "likely", method: m });
  if (f.state) obs.push({ field: "hq_state", value: f.state, confidence: "likely", method: m });
  if (f.industry) obs.push({ field: "industry", value: f.industry, confidence: "likely", method: m });
  if (f.revenue !== null) {
    obs.push({ field: "revenue_annual_usd", value: Math.round(f.revenue), confidence: kind, method: m });
    const band = revenueBand(f.revenue);
    if (band) obs.push({ field: "revenue_range", value: band, confidence: kind, method: m });
  }
  const emp = employeeBand(f.employees);
  if (emp) obs.push({ field: "employee_range", value: emp, confidence: "estimate", method: m });
  if (f.linkedin) obs.push({ field: "linkedin_url", value: f.linkedin, confidence: "likely", method: m });
  if (f.source === "hubspot" && f.id) obs.push({ field: "crm_company_id", value: f.id, confidence: "confirmed", method: m });
  if (f.raw) obs.push(...apolloGrowthObservations(f.raw, m));
  return obs;
}

/** The organization inside an Apollo enrich result, or null. */
export function apolloOrgRecord(result: unknown): Record<string, unknown> | null {
  const r = (Array.isArray(result) ? result[0] : result) as Record<string, unknown> | undefined;
  const org = (r?.organization ?? r) as Record<string, unknown> | undefined;
  return org && typeof org === "object" && org.name ? org : null;
}

function orgFirmo(org: Record<string, unknown>): Firmo {
  const num = (v: unknown) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);
  return {
    source: "apollo",
    raw: org,
    fundingDate: typeof org.latest_funding_round_date === "string" ? org.latest_funding_round_date.slice(0, 10) : null,
    fundingStage: typeof org.latest_funding_stage === "string" ? org.latest_funding_stage : null,
    name: String(org.name),
    country: (org.country as string) ?? null,
    state: (org.state as string) ?? null,
    industry: (org.industry as string) ?? null,
    employees: num(org.estimated_num_employees),
    revenue: num(org.annual_revenue),
    linkedin: (org.linkedin_url as string) ?? null,
    keywords: Array.isArray(org.keywords) ? (org.keywords as string[]).slice(0, 30).join(", ") : "",
  };
}

/** One enrichment job per run, capped at what's left of this source's monthly Apollo allowance. */
export async function apolloJobForRun(db: DB, apollo: NonNullable<GateTarget["apollo"]>): Promise<string | null> {
  const spent = await db
    .selectFrom("provider_runs")
    .select(sql<string>`coalesce(sum(case when billing_settled then coalesce(billed_usd, 0) else max_usd end), 0)`.as("c"))
    .where("adapter", "in", apollo.adapters)
    .where("created_at", ">=", sql<Date>`date_trunc('month', now())`)
    .executeTakeFirstOrThrow();
  const left = Math.round((apollo.monthlyCapUsd - Number(spent.c)) * 10000) / 10000;
  if (left < APOLLO_USD) return null;
  const job = await db
    .insertInto("enrichment_jobs")
    .values({ stage: "factors_gate", account_ids: [], groups: [], plan: JSON.stringify({ perAccount: [], byAdapter: {}, excluded: [] }), est_usd: 0, max_usd: left, created_by: "factors-gate" })
    .returning("id")
    .executeTakeFirstOrThrow();
  await approveJob(db, job.id, { capUsd: left, by: "factors-gate", approvalText: `${apollo.approval} Remaining this month: $${left}.` });
  return job.id;
}

// ---- HubSpot (warehouse) --------------------------------------------------------------------------

export type HubspotFirmo = { id: string; segment: string | null; name: string | null; country: string | null; state: string | null; industry: string | null; employees: number | null; revenue: number | null; excluded: string | null };

const EXCLUDED_TYPES: Record<string, string> = { PARTNER: "HubSpot partner", RESELLER: "HubSpot reseller", VENDOR: "HubSpot vendor", COMPETITOR: "competitor" };

export async function hubspotFirmographics(graphed: Graphed, domains: string[]): Promise<Map<string, HubspotFirmo>> {
  const out = new Map<string, HubspotFirmo>();
  if (!graphed.isConfigured()) return out;
  for (let i = 0; i < domains.length; i += 300) {
    const chunk = domains.slice(i, i + 300).filter((d) => /^[a-z0-9.-]+$/.test(d));
    if (!chunk.length) continue;
    type Row = { id: string; dom: string; segment: string | null; name: string | null; country: string | null; state: string | null; industry: string | null; emp: number | null; rev: number | null; stage: string | null; type: string | null; modified: string | null };
    await loadHubspotFields(graphed);
    const { results } = await graphed.warehouse.query<Row>(
      `select toString(id) as id, lower(property_domain) as dom, ${hcf("company", "business_segment")} as segment, property_name as name, coalesce(property_hs_country_code, property_country) as country,
         property_state as state, coalesce(property_industry, ${hcf("company", "parent_industry")}) as industry, property_numberofemployees as emp,
         property_annualrevenue as rev, property_lifecyclestage as stage, upper(coalesce(${hf("company", "property_type")}, '')) as type, toString(property_hs_lastmodifieddate) as modified
       from ${HUBSPOT_SCHEMA}.company
       where coalesce(_fivetran_deleted, false) = false and lower(property_domain) in (${chunk.map((d) => `'${d}'`).join(",")})`,
    );
    for (const r of results.sort((a, b) => (a.modified ?? "").localeCompare(b.modified ?? ""))) {
      const prev = out.get(r.dom);
      const excluded = r.stage === "customer" || r.stage === "evangelist" ? "already a customer (HubSpot)" : EXCLUDED_TYPES[r.type ?? ""] ?? null;
      out.set(r.dom, {
        id: r.id,
        segment: r.segment ?? prev?.segment ?? null,
        name: r.name ?? prev?.name ?? null,
        country: r.country ?? prev?.country ?? null,
        state: r.state ?? prev?.state ?? null,
        industry: r.industry ? r.industry.replace(/_/g, " ").toLowerCase() : prev?.industry ?? null,
        employees: r.emp && Number(r.emp) > 0 ? Number(r.emp) : prev?.employees ?? null,
        revenue: r.rev && Number(r.rev) > 0 ? Number(r.rev) : prev?.revenue ?? null,
        excluded: excluded ?? prev?.excluded ?? null,
      });
    }
  }
  return out;
}

// ---- review ------------------------------------------------------------------------------------

export async function reviewCandidate(db: DB, domain: string, decision: "approve" | "reject", by: string, note?: string): Promise<void> {
  const acc = await db.selectFrom("accounts").select(["id"]).where("domain", "=", domain).executeTakeFirst();
  if (!acc) throw new Error(`${domain} has no account`);
  const status = decision === "approve" ? "active" : "rejected";
  const gate = decision === "approve"
    ? { gate_status: "tam", gate_reason: `approved by ${by}${note ? `: ${note}` : ""}`, gate_checked_at: new Date() }
    : { gate_status: "rejected", gate_reason: `rejected by ${by}${note ? `: ${note}` : ""}`, gate_checked_at: new Date() };
  await db.updateTable("accounts").set({ tam_status: status } as never).where("id", "=", acc.id).where("tam_status", "<>", "alias").execute();
  await db.updateTable("factors_domains").set(gate).where("domain", "=", domain).execute();
  await db.updateTable("prospect_candidates").set(gate).where("domain", "=", domain).execute();
}
