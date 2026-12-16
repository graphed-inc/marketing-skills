import { sql, type Kysely } from "kysely";
import { z } from "zod";
import type { Graphed } from "@graphed-inc/sdk";
import { envSlice } from "../config";
import type { Database } from "../db/types";
import { SALES_CALL_SOURCE, salesCallNoteFilter } from "./call-intel";
import { companyDomains, hubspotTime, stageFromHubspot } from "./crm-lifecycle";
import { markParsed, runAdhoc, writeObservations } from "./enrichment";
import { factorsSetting } from "./factors";
import {
  apolloJobForRun, apolloOrgRecord, domainNoise, hubspotFirmographics, newGateReport, qualify, recheckRejections, storeScale,
  type Decision, type GateReport, type GateTarget, type QualifyContext, type StoreRules,
} from "./factors-gate";
import { normalizeDomain } from "./normalize";
import { STORE_FIELDS, lookupStore, storeFromApi, type StoreInfo } from "./storeleads";
import { hcf, hubspotSchema, loadHubspotFields, hf } from "./hubspot";

// More sources of new TAM accounts, from the largest sources already connected,
// all through the same ICP gate and auto-add as Factors:
//
//   hubspot         HubSpot companies with a SaaS or consumer industry and $1M–$1B revenue that aren't in
//                   the TAM. Free: HubSpot has the firmographics.
//   storeleads_new  (optional, needs a Store Leads token) Shopify/BigCommerce stores Store Leads first saw in the
//                   last 2 years (new brands and re-platformings: a platform move means new systems) already over $1M/yr.
//   sales_call      HubSpot companies we had a recorded sales call with (call notes) that aren't in the TAM. Free.
//                   Size floors are waived (a real sales conversation is evidence of fit); a segment is still required.
//   signup          free sign-ups (the HubSpot sign-up form in clients/hubspot.json) at companies not in the TAM (signups.ts). Free; normal gate and floors.
//   funding         startup funding announcements (US + EU news feeds, ~free). The company's domain comes
//                   from an Apollo name search, then an Apollo enrich confirms it's the same company
//                   (its latest round within 120 days of the announcement). Capped at $15/month.
//
// collect* adds new domains to prospect_candidates; runProspects() gates them in batches.

type DB = Kysely<Database>;

const HUBSPOT_SCHEMA = hubspotSchema();

export const FUNDING_APPROVAL = "Standing approval: Apollo company lookups for the funding feed, capped at $15/month.";
const SEARCH_USD = 0.0092; // apollo:organizations.search, per company returned

export const STORE_IG_APPROVAL = "Standing approval: Instagram follower lookups (~$0.002 each) on new Store Leads stores that miss the visit floor, capped at $10/month.";

// New Store Leads stores: US and Canada only, and enough real traffic or following to be worth a rep's time
// (10K visits/mo OR 5K followers). Store Leads' sales estimate is visits × a category factor ($5–$30 a visit), so "$1.5M" alone is only ~6K visits/mo.
export const STORE_RULES: StoreRules = {
  countries: ["US", "CA"],
  minVisits: 10_000,
  minFollowers: 5_000,
  instagram: { adapter: "storeleads_instagram", adapters: ["storeleads_instagram"], monthlyCapUsd: 10, approval: STORE_IG_APPROVAL },
};

export const SIGNUP_SOURCE = "Free sign-up (not in TAM sheet)";

export const TARGETS: Record<"hubspot" | "storeleads_new" | "funding" | "champion" | "sales_call" | "signup", GateTarget> = {
  hubspot: { table: "prospect_candidates", tamSource: "HubSpot company (not in TAM sheet)", apollo: null },
  // We've talked to them (a call note on the HubSpot company). No Apollo budget: the segment must come from free data
  // (Store Leads, HubSpot industry / business segment, homepage). Size floors are waived.
  sales_call: { table: "prospect_candidates", tamSource: SALES_CALL_SOURCE, apollo: null, sizeFloorWaived: true },
  // A buyer-side contact from one of our customers now works there (money-titles.ts checkChampions). Free.
  champion: { table: "prospect_candidates", tamSource: "Customer champion moved here", apollo: null },
  // Signed up for free in the product but isn't in the TAM (signups.ts syncSignups). Free; normal ICP gate and size floors.
  signup: { table: "prospect_candidates", tamSource: SIGNUP_SOURCE, apollo: null },
  storeleads_new: { table: "prospect_candidates", tamSource: "Store Leads new store", apollo: null, store: STORE_RULES },
  funding: {
    table: "prospect_candidates",
    tamSource: "Funding announcement",
    apollo: { adapter: "funding_apollo_org", adapters: ["funding_apollo_org", "funding_apollo_search"], monthlyCapUsd: 15, approval: FUNDING_APPROVAL },
  },
};
export type SourceKey = keyof typeof TARGETS;

/** tam_source values the gate writes, by source (for the `found_by` filter). */
export const TAM_SOURCES: Record<string, string> = {
  factors: "Factors website visit",
  hubspot: TARGETS.hubspot.tamSource,
  storeleads_new: TARGETS.storeleads_new.tamSource,
  funding: TARGETS.funding.tamSource,
  champion: TARGETS.champion.tamSource,
  sales_call: TARGETS.sales_call.tamSource,
  signup: TARGETS.signup.tamSource,
};

async function setState(db: DB, key: string, value: unknown) {
  await db.insertInto("app_settings").values({ key, value: JSON.stringify(value) }).onConflict((oc) => oc.column("key").doUpdateSet({ value: JSON.stringify(value), updated_at: new Date() })).execute();
}

/** Adds domains not already in the TAM (or already a candidate). Returns how many were new. */
async function addCandidates(db: DB, source: SourceKey, rows: { domain: string; ref: Record<string, unknown> }[]): Promise<number> {
  let added = 0;
  for (let i = 0; i < rows.length; i += 500) {
    const chunk = rows.slice(i, i + 500);
    const r = await sql`
      insert into prospect_candidates (domain, source, source_ref)
      select d, ${source}, r::jsonb from unnest(${chunk.map((c) => c.domain)}::text[], ${chunk.map((c) => JSON.stringify(c.ref))}::text[]) as t(d, r)
      where not exists (select 1 from accounts a where a.domain = t.d or t.d = any(a.aliases))
        and not exists (select 1 from factors_domains f where f.domain = t.d and f.gate_status in ('tam', 'approved', 'candidate'))
      on conflict (domain) do nothing`.execute(db);
    added += Number(r.numAffectedRows ?? 0);
  }
  return added;
}

/** A brand's own domain: no subdomain beyond www (allowing two-part country suffixes like co.uk). */
function isRootDomain(domain: string): boolean {
  const parts = domain.split(".");
  if (parts.length <= 2) return true;
  return parts.length === 3 && /^(co|com|net|org|ac|gov)$/.test(parts[1]) && parts[2].length === 2;
}

// ---- hubspot -----------------------------------------------------------------------------------------

const SAAS_IND = "software|information_technology|internet|computer|saas";
const CONSUMER_IND = "retail|consumer|apparel|cosmetic|food|beverage|luxury|sporting|wine|personal_care|health_wellness";

export async function collectHubspot(db: DB, graphed: Graphed): Promise<number> {
  if (!graphed.isConfigured()) return 0;
  type Row = { id: string; d: string; ind: string | null; rev: number | null };
  await loadHubspotFields(graphed);
  const { results } = await graphed.warehouse.query<Row>(
    `select toString(id) as id, lower(replaceRegexpOne(replaceRegexpOne(property_domain, '^https?://', ''), '^www\\\\.', '')) as d,
       lower(coalesce(property_industry, ${hcf("company", "parent_industry")}, '')) as ind, property_annualrevenue as rev
     from ${HUBSPOT_SCHEMA}.company
     where coalesce(_fivetran_deleted, false) = false and property_domain != ''
       and property_annualrevenue between 1000000 and 1000000000
       and lower(coalesce(property_lifecyclestage, '')) not in ('customer', 'evangelist')
       and upper(coalesce(${hf("company", "property_type")}, '')) not in ('PARTNER', 'RESELLER', 'VENDOR', 'COMPETITOR')
       and match(lower(coalesce(property_industry, '') || ' ' || coalesce(${hcf("company", "parent_industry")}, '')), %(ind)s)`,
    { ind: `${SAAS_IND}|${CONSUMER_IND}` }, // passed as a parameter, never inlined
  );
  const rows = results
    .map((r) => ({ n: normalizeDomain(r.d), r }))
    .filter((x) => x.n.ok && !domainNoise(x.n.domain))
    .map((x) => ({ domain: (x.n as { domain: string }).domain, ref: { hubspot_id: x.r.id, industry: x.r.ind, revenue: x.r.rev } }));
  const added = await addCandidates(db, "hubspot", rows);
  await setState(db, "prospect_hubspot_collected", { at: new Date().toISOString(), seen: rows.length, added });
  return added;
}

// ---- storeleads_new ---------------------------------------------------------------------------------

const slEnv = z.object({ STORELEADS_TOKEN: z.string().min(10) });

/**
 * Daily: stores Store Leads first saw since the last run (cursor in prospect_storeleads_state).
 * `resweep` (weekly): the whole 2-year window again, without moving the cursor. The daily
 * cursor never looks back, so a store first seen months ago that has since grown past $1M (or 10K visits)
 * was never picked up. A re-sweep also re-opens "too small" rejections
 * whose visits have now cleared the floor, so the gate checks them again.
 */
export async function collectStoreLeads(db: DB, opts: { maxPages?: number; resweep?: boolean } = {}): Promise<number> {
  const token = envSlice(slEnv).STORELEADS_TOKEN;
  const auth = token.startsWith("Bearer ") ? token : `Bearer ${token}`;
  const state = await factorsSetting<{ since: string } | null>(db, "prospect_storeleads_state", null);
  const window = new Date(Date.now() - 730 * 86400000).toISOString().slice(0, 19) + "Z";
  const since = opts.resweep ? window : state?.since ?? window;
  const startedAt = new Date().toISOString().slice(0, 19) + "Z";
  let cursor: string | null = null;
  let added = 0;
  let reopened = 0;
  let pages = 0;
  for (;;) {
    const p = new URLSearchParams({
      "f:cratmin": since, "f:ds": "Active", "f:ermin": "8333333", "f:ermax": "8333333333", // $1M–$1B a year, in monthly cents
      // Shopify + BigCommerce only: that's where DTC brands are, and where Store Leads' sales estimates hold up —
      // on Wix/Squarespace/custom sites they're traffic-based (restaurants and event sites came through as "$50M stores").
      "f:p": "shopify,bigcommerce", "f:p:op": "or",
      "f:cc": STORE_RULES.countries.join(","), "f:cc:op": "or",
      fields: `${STORE_FIELDS},created_at`,
      page_size: "300", sort: "-er,rank",
    });
    if (cursor) p.set("cursor", cursor);
    const res = await fetch(`https://storeleads.app/json/api/v1/all/domain?${p}`, { headers: { authorization: auth, "user-agent": "tam-database/1.0" }, signal: AbortSignal.timeout(60_000) });
    if (res.status === 429) { await new Promise((r) => setTimeout(r, 5000)); continue; }
    if (!res.ok) throw new Error(`Store Leads HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const body = (await res.json()) as { domains?: Record<string, unknown>[]; next_cursor?: string | null; has_next_page?: boolean };
    const rows: { domain: string; ref: Record<string, unknown> }[] = [];
    for (const d of body.domains ?? []) {
      const n = normalizeDomain(String(d.name ?? ""));
      if (!n.ok || n.hosted || !isRootDomain(n.domain) || domainNoise(n.domain)) continue; // subdomains inherit big parents' sales
      const store = storeFromApi(n.domain, d);
      rows.push({ domain: n.domain, ref: { store, first_seen_on_platform: d.created_at ?? null } });
    }
    added += await addCandidates(db, "storeleads_new", rows);
    if (opts.resweep) reopened += await reopenGrownStores(db, rows);
    pages++;
    cursor = body.has_next_page ? body.next_cursor ?? null : null;
    if (!cursor || (opts.maxPages !== undefined && pages >= opts.maxPages)) break;
  }
  if (opts.resweep) {
    if (!cursor) await setState(db, "prospect_storeleads_resweep", { at: new Date().toISOString(), pages, added, reopened });
  } else if (!cursor) await setState(db, "prospect_storeleads_state", { since: startedAt, lastAdded: added, at: startedAt });
  return added + reopened;
}

/** Rejected for scale, but Store Leads now shows enough visits: refresh the store data and send it back through the gate. */
async function reopenGrownStores(db: DB, rows: { domain: string; ref: Record<string, unknown> }[]): Promise<number> {
  const grown = rows.filter((r) => ((r.ref.store as StoreInfo | undefined)?.visits ?? 0) >= STORE_RULES.minVisits);
  if (!grown.length) return 0;
  const r = await sql`
    update prospect_candidates p set source_ref = t.r::jsonb, gate_status = 'pending', gate_reason = null, gate_checked_at = null
    from unnest(${grown.map((g) => g.domain)}::text[], ${grown.map((g) => JSON.stringify(g.ref))}::text[]) as t(d, r)
    where p.domain = t.d and p.source = 'storeleads_new' and p.gate_status = 'rejected' and p.gate_reason like '%too small%'
      and p.gate_reason not like 'rejected by %' -- a reviewer's removal is permanent
      and not exists (select 1 from accounts a where (a.domain = t.d or t.d = any(a.aliases)) and a.tam_status <> 'rejected')`.execute(db);
  return Number(r.numAffectedRows ?? 0);
}

/**
 * Re-checks stores auto-added before STORE_RULES applied (any country, revenue only) and pulls the ones that
 * fail. A failure leaves the TAM as an automatic gate
 * rejection, not a reviewer removal, so it's re-checked if the rules change. Resumable: a store
 * already re-checked has `scale` in its evidence.
 */
export async function recheckStoreAdds(db: DB, graphed: Graphed, log: (m: string) => void = () => {}): Promise<{ checked: number; kept: number; removed: number; waiting: number; report: GateReport }> {
  const out = { checked: 0, kept: 0, removed: 0, waiting: 0, report: newGateReport() };
  const rows = await sql<{ domain: string; account_id: string; source_ref: { store: StoreInfo }; gate_reason: string | null; gate_evidence: Record<string, unknown> | null }>`
    select p.domain, a.id as account_id, p.source_ref, p.gate_reason, p.gate_evidence
    from prospect_candidates p join accounts a on a.domain = p.domain
    where p.source = 'storeleads_new' and p.gate_status = 'approved' and a.tam_status = 'active' and a.tam_source = ${TARGETS.storeleads_new.tamSource}
      and p.gate_evidence->'scale' is null
    order by p.domain`.execute(db).then((r) => r.rows);
  const ctx: QualifyContext = { db, graphed, target: TARGETS.storeleads_new, report: out.report, crm: new Map() };
  for (const row of rows) {
    let store = row.source_ref.store;
    if (STORE_RULES.countries.includes(store.countryCode?.toUpperCase() ?? "") && store.visits === undefined) {
      const r = await lookupStore(row.domain);
      if ("error" in r) { out.waiting++; continue; }
      if (r.found) store = r.store;
    }
    const sc = await storeScale(ctx, row.domain, store, STORE_RULES);
    if (sc === "waiting") { out.waiting++; continue; }
    out.checked++;
    const evidence = JSON.stringify({ ...(row.gate_evidence ?? {}), scale: sc.scale });
    if (sc.ok) {
      const reason = `${(row.gate_reason ?? "").replace(/\s*\(auto-added\)$/, "")} · ${sc.text} (auto-added)`;
      await db.updateTable("prospect_candidates").set({ gate_reason: reason, gate_evidence: evidence }).where("domain", "=", row.domain).execute();
      if (sc.observations.length) await writeObservations(db, null, row.account_id, "factors_gate", { observations: sc.observations });
      out.kept++;
    } else {
      await db.updateTable("accounts").set({ tam_status: "rejected" } as never).where("id", "=", row.account_id).execute();
      await db.updateTable("prospect_candidates").set({ gate_status: "rejected", gate_reason: `re-checked against the store rules: ${sc.text}`, gate_evidence: evidence, gate_checked_at: new Date() }).where("domain", "=", row.domain).execute();
      out.removed++;
    }
    if (out.checked % 200 === 0) log(`store re-check: ${out.checked}/${rows.length} — ${out.kept} kept, ${out.removed} removed, ${out.report.igCalls ?? 0} Instagram lookups ($${(out.report.igUsd ?? 0).toFixed(2)})`);
  }
  return out;
}

// ---- funding ----------------------------------------------------------------------------------------

type FundingSignal = { signalId: string; companyName: string; roundType: string | null; amount: number | null; announcedDate: string; sourceUrl: string; sourceName: string };

const EARLY_ROUND = /^(pre-?seed|seed|series a|series b)$/i;

/** Headline fragments and junk the feed sometimes puts in companyName. */
function cleanName(raw: string): string | null {
  let n = raw.replace(/^[A-Z][a-z]+(['’]s)?[ -]based\s+/, "").replace(/^(Copenhagen|London|Berlin|Paris|Spain|Leipzig|Stockholm|Amsterdam|Dublin)(['’]s)?\s+/i, "");
  n = n.replace(/^(Human cell programming company|AI startup|startup|fintech)\s+/i, "").trim();
  if (!n || n.length > 40 || /[:?!]/.test(n) || n.split(/\s+/).length > 4 || /\b(summit|tired of|supporting|takes over)\b/i.test(n)) return null;
  return n;
}

export async function collectFunding(db: DB, graphed: Graphed, log: (m: string) => void = () => {}): Promise<{ signals: number; kept: number; resolved: number; added: number; usd: number }> {
  const out = { signals: 0, kept: 0, resolved: 0, added: 0, usd: 0 };
  if (!graphed.isConfigured()) return out;
  const state = await factorsSetting<{ since: string; seen: string[] } | null>(db, "prospect_funding_state", null);
  const since = state?.since ?? new Date(Date.now() - 14 * 86400000).toISOString().slice(0, 10);
  const seen = new Set(state?.seen ?? []);
  const signals: FundingSignal[] = [];
  for (const region of ["us", "eu"]) {
    const run = await graphed.tools.start("getleads:funding.signals", { limit: 500, region, since });
    const done = await graphed.tools.wait(run.id, { timeoutSeconds: 120 });
    if (done.status !== "ready") { log(`funding feed ${region}: ${done.status}`); continue; }
    const body = (await graphed.tools.downloadResult(run.id)) as { data?: FundingSignal[]; signals?: FundingSignal[] };
    signals.push(...(body.data ?? body.signals ?? []));
  }
  out.signals = signals.length;
  const target = TARGETS.funding;
  let job: string | null | undefined;
  for (const s of signals) {
    if (seen.has(s.signalId)) continue;
    seen.add(s.signalId);
    const name = cleanName(s.companyName ?? "");
    const early = s.roundType ? EARLY_ROUND.test(s.roundType.trim()) : (s.amount ?? 0) > 0 && (s.amount ?? 0) <= 60_000_000;
    if (!name || !early) continue;
    out.kept++;
    job ??= await apolloJobForRun(db, target.apollo!);
    if (!job) { log("funding: Apollo allowance used up this month"); break; }
    const r = await runAdhoc(db, graphed.tools, job, { accountId: null, adapter: "funding_apollo_search", toolId: "apollo:organizations.search", estUsd: SEARCH_USD, maxUsd: SEARCH_USD, freshnessDays: 180, input: { name, perPage: 1 } });
    if (r.status !== "fresh" && r.status !== "cached") { if (r.status === "blocked") break; continue; }
    if (r.status === "fresh") out.usd += r.billedUsd ?? SEARCH_USD;
    const org = ((r.result as { organizations?: Record<string, unknown>[] })?.organizations ?? [])[0];
    await markParsed(db, r.runId, { answered: [], observations: 0, notes: [org ? "organization found" : "no match"] });
    const n = normalizeDomain(String(org?.primaryDomain ?? org?.primary_domain ?? org?.websiteUrl ?? org?.website_url ?? ""));
    if (!n.ok || domainNoise(n.domain)) continue;
    out.resolved++;
    out.added += await addCandidates(db, "funding", [{ domain: n.domain, ref: { name, round: s.roundType, amount: s.amount, announced: s.announcedDate, source: s.sourceName, url: s.sourceUrl } }]);
  }
  await setState(db, "prospect_funding_state", { since: new Date().toISOString().slice(0, 10), seen: [...seen].slice(-2000) });
  return out;
}


// ---- sales_call ---------------------------------------------------------------------------------------
// Companies we've had a sales conversation with (a call note on the HubSpot company) that aren't in the TAM.
// The note filter is call-intel.ts's (salesCallNoteFilter(): clients/hubspot.json call_notes) and the
// company → domain matching is its companyDomains() (domain, website, additional domains), so an account added here
// is exactly one that call intel can attach those notes to.

const OFF_LIMITS_STAGES = new Set(["customer", "churned", "disqualified", "competitor", "vendor"]);
const OFF_LIMITS_TYPES = new Set(["PARTNER", "RESELLER", "VENDOR", "COMPETITOR"]);

export interface SalesCallCompany {
  id: string; //            HubSpot company id
  domain: string; //        the one we'd add
  domains: string[]; //     every domain the company claims
  name: string | null;
  stage: string | null;
  notes: number;
  lastNote: string | null;
}
export interface SalesCallFound { companies: SalesCallCompany[]; companiesWithNotes: number; skipped: Record<string, number> }

/** HubSpot companies with a sales-call note, minus customers / partners / vendors / competitors / unusable domains. Warehouse only. */
export async function findSalesCallCompanies(graphed: Graphed): Promise<SalesCallFound> {
  type Row = { id: string; dom: string | null; web: string | null; extra: string | null; name: string | null; stage: string | null; ty: string | null; notes: number; last_at: string | null };
  await loadHubspotFields(graphed);
  const { results } = await graphed.warehouse.query<Row>(
    `select toString(ec.company_id) as id, any(c.property_domain) as dom, any(c.property_website) as web, any(${hf("company", "property_hs_additional_domains", "c.")}) as extra,
       any(c.property_name) as name, any(c.property_lifecyclestage) as stage, any(upper(coalesce(${hf("company", "property_type", "c.")}, ''))) as ty,
       count(distinct n.engagement_id) as notes, toString(max(n.property_hs_timestamp)) as last_at
     from ${HUBSPOT_SCHEMA}.engagement_note n
     join ${HUBSPOT_SCHEMA}.engagement_company ec on ec.engagement_id = n.engagement_id
     join ${HUBSPOT_SCHEMA}.company c on c.id = ec.company_id
     where coalesce(n._fivetran_deleted, false) = false and coalesce(c._fivetran_deleted, false) = false
       and ${salesCallNoteFilter()}
     group by ec.company_id`,
  );
  const skipped: Record<string, number> = {};
  const skip = (why: string) => { skipped[why] = (skipped[why] ?? 0) + 1; };
  const companies: SalesCallCompany[] = [];
  for (const r of results) {
    const stage = stageFromHubspot(r.stage);
    if (stage && OFF_LIMITS_STAGES.has(stage)) { skip(`HubSpot stage ${stage}`); continue; }
    if (OFF_LIMITS_TYPES.has((r.ty ?? "").toUpperCase())) { skip(`HubSpot type ${(r.ty ?? "").toLowerCase()}`); continue; }
    const domains = companyDomains(r);
    if (!domains.length) { skip("no usable domain"); continue; }
    const noise = domains.map(domainNoise);
    if (noise.every((n) => n)) { skip("free-mail, blocked or hosted-store domain"); continue; }
    const domain = domains.find((_, i) => !noise[i])!;
    companies.push({ id: r.id, domain, domains, name: r.name, stage, notes: Number(r.notes), lastNote: hubspotTime(r.last_at) ? new Date(hubspotTime(r.last_at)!).toISOString().slice(0, 10) : null });
  }
  return { companies, companiesWithNotes: results.length, skipped };
}

/** Which of these domains are already in the TAM (as a domain or an alias). Two equi-lookups, never `domain = x or x = any(aliases)`. */
export async function domainsInTam(db: DB, domains: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (let i = 0; i < domains.length; i += 1000) {
    const chunk = domains.slice(i, i + 1000);
    for (const r of await sql<{ d: string }>`select domain as d from accounts where domain = any(${chunk}::text[])`.execute(db).then((x) => x.rows)) out.add(r.d);
    for (const r of await sql<{ d: string }>`select unnest(aliases) as d from accounts where aliases && ${chunk}::text[]`.execute(db).then((x) => x.rows)) out.add(r.d);
  }
  return out;
}

/** Collected companies whose domains aren't in the TAM yet. */
export function notInTam(companies: SalesCallCompany[], inTam: Set<string>): SalesCallCompany[] {
  return companies.filter((c) => !c.domains.some((d) => inTam.has(d)));
}

/**
 * Weekly, free: adds the not-yet-in-TAM sales-call companies to prospect_candidates for the gate. A domain another
 * source already queued and not yet decided (or auto-rejected on size) moves to this source, so the waived size
 * floor applies; a reviewer's removal stays final and an approved one is already in the TAM.
 */
export async function collectSalesCalls(db: DB, graphed: Graphed, log: (m: string) => void = () => {}): Promise<{ found: number; notInTam: number; queued: number }> {
  if (!graphed.isConfigured()) return { found: 0, notInTam: 0, queued: 0 };
  const found = await findSalesCallCompanies(graphed);
  // Two HubSpot companies can share one domain; one upsert statement may not touch the same row twice, so keep
  // the company with the most call notes per domain.
  const byDomain = new Map<string, (typeof found.companies)[number]>();
  for (const c of notInTam(found.companies, await domainsInTam(db, found.companies.flatMap((c) => c.domains)))) {
    const cur = byDomain.get(c.domain);
    if (!cur || c.notes > cur.notes) byDomain.set(c.domain, c);
  }
  const fresh = [...byDomain.values()];
  let queued = 0;
  for (let i = 0; i < fresh.length; i += 500) {
    const chunk = fresh.slice(i, i + 500);
    const refs = chunk.map((c) => JSON.stringify({ hubspot_id: c.id, name: c.name, stage: c.stage, notes: c.notes, last_note: c.lastNote, alt_domains: c.domains.filter((d) => d !== c.domain) }));
    const r = await sql`
      insert into prospect_candidates (domain, source, source_ref)
      select d, 'sales_call', r::jsonb from unnest(${chunk.map((c) => c.domain)}::text[], ${refs}::text[]) as t(d, r)
      on conflict (domain) do update set source = 'sales_call', source_ref = excluded.source_ref, gate_status = 'pending', gate_reason = null, gate_checked_at = null
      where prospect_candidates.source <> 'sales_call' and prospect_candidates.gate_status in ('pending', 'rejected', 'noise')
        and coalesce(prospect_candidates.gate_reason, '') not like 'rejected by %'`.execute(db);
    queued += Number(r.numAffectedRows ?? 0);
  }
  await setState(db, "prospect_sales_call_collected", { at: new Date().toISOString(), companies: found.companiesWithNotes, skipped: found.skipped, notInTam: fresh.length, queued });
  log(`sales_call: ${found.companiesWithNotes} companies with call notes, ${found.companies.length} eligible, ${fresh.length} not in the TAM, ${queued} queued`);
  return { found: found.companies.length, notInTam: fresh.length, queued };
}

/** Buckets a gate reason for the dry-run summary (numbers and domain-specific bits stripped). */
export function reasonBucket(reason: string): string {
  const r = reason.replace(/\s*\(auto-added\)$/, "");
  if (/^no segment/.test(r)) return "no segment (not a store, not shown to be software)";
  if (/^not retail/.test(r)) return "not retail (store category or HubSpot industry)";
  if (/^not SaaS/.test(r)) return "not SaaS (industry)";
  if (/agency \/ accounting \/ consulting firm/.test(r)) return "agency / accounting / consulting firm";
  if (/already a customer/.test(r)) return "already a customer (HubSpot)";
  if (/^HubSpot (partner|reseller|vendor)|^competitor/.test(r)) return "partner, vendor or competitor (HubSpot)";
  if (/not a store and not a software/.test(r)) return "not a store and not a software company (homepage)";
  if (/looks like a store but Store Leads/.test(r)) return "looks like a store, no Store Leads record";
  if (/self-hosted/.test(r)) return "self-hosted site, not clearly a store";
  return r.replace(/[0-9$.,]+[KMB]?/g, "#").slice(0, 70);
}

export interface SalesCallDryRun {
  companiesWithNotes: number;
  eligible: number;
  skipped: Record<string, number>;
  inTamAlready: number;
  gated: number;
  wouldAdd: number;
  wouldAddBySegment: Record<string, number>;
  rejected: Record<string, number>;
  waiting: number;
  /** HubSpot's own view of the companies we'd gate: business segment, and whether its industry says software */
  hubspotHints: Record<string, number>;
  notes: string[];
  samples: { domain: string; decision: string; reason: string }[];
}

/**
 * The collector and the gate with every write skipped: counts what would be queued, then what the gate would add or
 * reject by reason. Free calls only (warehouse, Store Leads subscription, homepages). `inTam` lets a caller without
 * database access supply the TAM's domains.
 */
export async function dryRunSalesCalls(graphed: Graphed, opts: { db?: DB; inTam?: Set<string>; limit?: number; concurrency?: number; log?: (m: string) => void } = {}): Promise<SalesCallDryRun> {
  const log = opts.log ?? (() => {});
  const found = await findSalesCallCompanies(graphed);
  const inTam = opts.inTam ?? (opts.db ? await domainsInTam(opts.db, found.companies.flatMap((c) => c.domains)) : new Set<string>());
  const fresh = notInTam(found.companies, inTam);
  const todo = fresh.slice(0, opts.limit ?? fresh.length);
  log(`sales_call dry run: ${found.companiesWithNotes} companies with call notes, ${found.companies.length} eligible, ${found.companies.length - fresh.length} already in the TAM, gating ${todo.length}`);
  const report = newGateReport();
  const dry = new Map<string, Decision>();
  const ctx: QualifyContext = { db: null as never, graphed, target: TARGETS.sales_call, report, crm: await hubspotFirmographics(graphed, todo.map((c) => c.domain)), dry };
  const hubspotHints: Record<string, number> = {};
  for (const c of todo) {
    const hs = ctx.crm.get(c.domain);
    const key = `business segment: ${(hs?.segment ?? "none").toLowerCase()}${hs?.industry && /software|information technology|internet|computer|saas/.test(hs.industry) ? " (industry says software)" : ""}`;
    hubspotHints[key] = (hubspotHints[key] ?? 0) + 1;
  }
  // Without a Store Leads token (it isn't available on a laptop) every gate call would wait, so only the collector numbers are real.
  let storeLeads = true;
  try { envSlice(slEnv); } catch { storeLeads = false; }
  if (!storeLeads) todo.length = 0;
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < todo.length) {
      const c = todo[next++];
      try {
        await qualify(ctx, c.domain, { evidence: { found_by: "sales_call", source: { hubspot_id: c.id, notes: c.notes } } });
      } catch (e) {
        report.notes.push(`${c.domain}: ${e instanceof Error ? e.message : String(e)}`);
        report.waiting++;
      }
      if (++done % 100 === 0) log(`sales_call dry run: ${done}/${todo.length} gated`);
    }
  };
  await Promise.all(Array.from({ length: opts.concurrency ?? 4 }, worker));
  const out: SalesCallDryRun = {
    companiesWithNotes: found.companiesWithNotes, eligible: found.companies.length, skipped: found.skipped, inTamAlready: found.companies.length - fresh.length,
    gated: todo.length, hubspotHints, wouldAdd: 0, wouldAddBySegment: {}, rejected: {}, waiting: report.waiting, notes: [...(storeLeads ? [] : [`STORELEADS_TOKEN is not available in this environment, so the gate was not run (${fresh.length} companies would be gated); counts above the gate are exact`]), ...report.notes.slice(0, 10)], samples: [],
  };
  for (const [domain, d] of dry) {
    if (d.status === "candidate") {
      out.wouldAdd++;
      out.wouldAddBySegment[d.segment ?? "unknown"] = (out.wouldAddBySegment[d.segment ?? "unknown"] ?? 0) + 1;
    } else {
      const b = reasonBucket(d.reason);
      out.rejected[b] = (out.rejected[b] ?? 0) + 1;
    }
    if (out.samples.length < 12 && (out.samples.length < 6 || d.status !== "candidate")) out.samples.push({ domain, decision: d.status, reason: d.reason.slice(0, 160) });
  }
  return out;
}

// ---- gate ---------------------------------------------------------------------------------------------

/**
 * Gates pending prospect candidates: small sources first (funding, then Store Leads), then the
 * HubSpot backlog, until `max` domains or the time budget is used.
 */
export async function runProspects(db: DB, graphed: Graphed, opts: { max?: number; timeBudgetMs?: number; log?: (m: string) => void } = {}): Promise<Record<SourceKey, GateReport>> {
  const log = opts.log ?? (() => {});
  const t0 = Date.now();
  const budget = opts.timeBudgetMs ?? 2 * 3600_000;
  let left = opts.max ?? 1500;
  const reports = { champion: newGateReport(), signup: newGateReport(), sales_call: newGateReport(), funding: newGateReport(), storeleads_new: newGateReport(), hubspot: newGateReport() } as Record<SourceKey, GateReport>;
  await recheckRejections(db, "prospect_candidates", reports.hubspot);

  for (const source of ["champion", "signup", "sales_call", "funding", "storeleads_new", "hubspot"] as SourceKey[]) {
    if (left <= 0 || Date.now() - t0 > budget) break;
    const report = reports[source];
    const pending = await sql<{ domain: string; source_ref: Record<string, unknown> }>`
      select p.domain, p.source_ref from prospect_candidates p left join accounts a on a.id = p.account_id
      where p.source = ${source} and p.gate_status = 'pending' and (p.account_id is null or a.tam_status = 'rejected')
      order by p.first_seen, p.domain limit ${left}`.execute(db).then((r) => r.rows);
    if (!pending.length) continue;
    // Domains that reached the TAM another way since they were collected.
    const inTam = new Set((await db.selectFrom("accounts").select("domain").where("domain", "in", pending.map((p) => p.domain)).where("tam_status", "in", ["active", "alias"]).execute()).map((r) => r.domain));
    const ctx: QualifyContext = { db, graphed, target: TARGETS[source], report, crm: await hubspotFirmographics(graphed, pending.map((p) => p.domain)) };
    for (const p of pending) {
      if (Date.now() - t0 > budget) break;
      left--;
      if (inTam.has(p.domain)) { await db.updateTable("prospect_candidates").set({ gate_status: "tam", gate_checked_at: new Date() }).where("domain", "=", p.domain).execute(); continue; }
      const noise = domainNoise(p.domain);
      if (noise) { await db.updateTable("prospect_candidates").set({ gate_status: "noise", gate_reason: noise, gate_checked_at: new Date() }).where("domain", "=", p.domain).execute(); report.noise++; continue; }
      const extra: Parameters<typeof qualify>[2] = { evidence: { found_by: source, source: p.source_ref } };
      if (source === "storeleads_new") extra.store = (p.source_ref as { store: StoreInfo }).store;
      if (source === "funding") {
        const org = await fundingEnrich(ctx, p.domain, p.source_ref as { announced: string });
        if (org === "stop") break;
        if (org === "mismatch" || org === null) {
          await db.updateTable("prospect_candidates").set({ gate_status: "rejected", gate_reason: org === "mismatch" ? "Apollo's record for this domain shows no round near the announcement (name matched a different company)" : "Apollo has no record of the company", gate_checked_at: new Date() }).where("domain", "=", p.domain).execute();
          report.rejected++;
          continue;
        }
        extra.org = org;
      }
      if ((await qualify(ctx, p.domain, extra)) === "stop") break;
    }
    log(`prospects ${source}: ${report.candidates} added, ${report.rejected} rejected, ${report.noise} noise, ${report.waiting} waiting`);
  }
  return reports;
}

/** Apollo enrich for a funding candidate; confirms the name search found the company that raised. */
async function fundingEnrich(ctx: QualifyContext, domain: string, ref: { announced: string }): Promise<Record<string, unknown> | null | "mismatch" | "stop"> {
  const apollo = ctx.target.apollo!;
  if (ctx.apolloJob === undefined) ctx.apolloJob = await apolloJobForRun(ctx.db, apollo);
  if (!ctx.apolloJob) return "stop";
  const r = await runAdhoc(ctx.db, ctx.graphed.tools, ctx.apolloJob, { accountId: null, adapter: apollo.adapter, toolId: "apollo:organizations.enrich", estUsd: SEARCH_USD, maxUsd: SEARCH_USD, freshnessDays: 180, input: { domain } });
  if (r.status === "blocked") return "stop";
  if (r.status !== "fresh" && r.status !== "cached") return null;
  if (r.status === "fresh") { ctx.report.apolloCalls++; ctx.report.apolloUsd += r.billedUsd ?? SEARCH_USD; }
  const org = apolloOrgRecord(r.result);
  await markParsed(ctx.db, r.runId, { answered: [], observations: 0, notes: [org ? "organization found" : "no organization"] });
  if (!org) return null;
  const dates = [org.latest_funding_round_date, ...((org.funding_events as { date?: string }[] | undefined) ?? []).map((e) => e.date)].filter((d): d is string => typeof d === "string");
  const near = dates.some((d) => Math.abs(Date.parse(d) - Date.parse(ref.announced)) < 120 * 86400000);
  return near ? org : "mismatch";
}
