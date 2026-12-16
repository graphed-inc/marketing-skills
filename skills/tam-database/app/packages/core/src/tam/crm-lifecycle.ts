import { sql, type Kysely } from "kysely";
import type { Graphed } from "@graphed-inc/sdk";
import type { Database } from "../db/types";
import { normalizeDomain } from "./normalize";
import { hubspotSchema, loadHubspotFields, hf, hasHubspotTable, minCompanies, lifecycleStageOverrides, configVersion } from "./hubspot";

// HubSpot company lifecycle stage → accounts.crm_lifecycle, last contacted → crm_last_contacted and
// company owner → crm_owner_id (owners and their AE flag in crm_owners). Lifecycle stage is the CRM's own
// account exclusion list, so it is the one source of truth here too.
//
//   prospect = active open deal · pipeline = active open qualified deal · customer = customer
//
// Hidden by default everywhere the TAM is read (UI, API, exports, saved segments):
// competitor, disqualified, customer, churned, prospect, pipeline. Each can be unchecked.

export const HUBSPOT_SCHEMA = hubspotSchema();

// App stages and the HubSpot lifecyclestage values that map to them. HubSpot's standard stages are
// mapped here; portals with custom stages (numeric option ids) add theirs in clients/hubspot.json
// `lifecycle_stages`. Order = precedence when several company records share a domain: the most
// off-limits stage wins, so a stray duplicate can never un-hide a customer.
export const CRM_STAGES = [
  { slug: "customer", ids: ["customer", "evangelist"], label: "Customer" },
  { slug: "pipeline", ids: ["opportunity"], label: "Pipeline (open qualified deal)" },
  { slug: "prospect", ids: ["salesqualifiedlead"], label: "Prospect (open deal)" },
  { slug: "churned", ids: [], label: "Churned" },
  { slug: "disqualified", ids: [], label: "Disqualified" },
  { slug: "competitor", ids: [], label: "Competitor" },
  { slug: "vendor", ids: [], label: "Vendor" },
  { slug: "lost", ids: [], label: "Lost" },
  { slug: "identified", ids: ["subscriber", "lead", "marketingqualifiedlead"], label: "Identified" },
  { slug: "unknown", ids: [], label: "Unknown" },
  { slug: "other", ids: [], label: "Other HubSpot stage" }, // a stage this map does not know
] as const;

export type CrmStage = (typeof CRM_STAGES)[number]["slug"];
export const CRM_STAGE_SLUGS = CRM_STAGES.map((s) => s.slug) as [CrmStage, ...CrmStage[]];
export const CRM_STAGE_LABEL = new Map<string, string>(CRM_STAGES.map((s) => [s.slug, s.label]));
export const DEFAULT_CRM_EXCLUDE: CrmStage[] = ["customer", "pipeline", "prospect", "churned", "disqualified", "competitor"];

let byId: { v: number; map: Map<string, CrmStage> } | null = null;
function stageMap(): Map<string, CrmStage> {
  if (byId && byId.v === configVersion) return byId.map;
  const map = new Map<string, CrmStage>();
  for (const s of CRM_STAGES) for (const id of s.ids) map.set(id, s.slug);
  for (const [slug, ids] of Object.entries(lifecycleStageOverrides())) {
    if (CRM_STAGES.some((s) => s.slug === slug)) for (const id of ids) map.set(id, slug as CrmStage);
  }
  byId = { v: configVersion, map };
  return map;
}
const RANK = new Map<string, number>(CRM_STAGES.map((s, i) => [s.slug, i]));

export function stageFromHubspot(raw: string | null | undefined): CrmStage | null {
  const v = (raw ?? "").trim();
  if (!v) return null;
  return stageMap().get(v) ?? "other";
}

/** The more off-limits of two stages (null = no stage). */
export function stricterStage(a: CrmStage | null | undefined, b: CrmStage | null | undefined): CrmStage | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return RANK.get(a)! <= RANK.get(b)! ? a : b;
}

/** Domains a HubSpot company claims: primary domain, website, and additional domains. */
export function companyDomains(r: { dom: string | null; web: string | null; extra: string | null }): string[] {
  const out = new Set<string>();
  for (const raw of [r.dom, r.web, ...(r.extra ?? "").split(/[;,\s]+/)]) {
    const d = normalizeDomain(raw);
    if (d.ok) out.add(d.domain);
  }
  return [...out];
}

// AEs = active owners on these HubSpot teams. AEs hold a named book of accounts; the rest of the TAM should
// have no owner or a non-AE owner (an SDR, a bulk-import owner), and those accounts stay open to prospect.
// No team is an AE team until you say so: set the team ids in Admin, or `npm run crm -- --ae-teams <id,id>`
// (list them with `graphed warehouse query -- "select team_id, count() from <hubspot schema>.owner_team group by 1"`).
export const DEFAULT_AE_TEAMS: string[] = []; // HubSpot team ids whose owners count as AEs (set in Admin)

export interface AeConfig { teams: string[]; include: string[]; exclude: string[] } // include/exclude = owner ids

export async function aeConfig(db: Kysely<Database>): Promise<AeConfig> {
  const row = await db.selectFrom("app_settings").select("value").where("key", "=", "crm_ae").executeTakeFirst();
  const v = (row?.value ?? {}) as Partial<AeConfig>;
  return { teams: v.teams ?? DEFAULT_AE_TEAMS, include: v.include ?? [], exclude: v.exclude ?? [] };
}

type Owner = { active: boolean; ae: boolean };

/** HubSpot owners + teams → crm_owners, with each owner's AE flag. */
async function syncOwners(db: Kysely<Database>, graphed: Graphed, ae: AeConfig): Promise<Map<string, Owner>> {
  type Row = { id: string; first: string | null; last: string | null; email: string | null; active: boolean | number | null; teams: string };
  await loadHubspotFields(graphed);
  const { results } = await graphed.warehouse.query<Row>(
    hasHubspotTable("owner_team")
      ? `select toString(o.owner_id) as id, any(o.first_name) as first, any(o.last_name) as last, any(o.email) as email, any(o.is_active) as active,
       arrayStringConcat(groupArrayIf(toString(t.team_id), t.team_id is not null and coalesce(t._fivetran_deleted, false) = false), ',') as teams
     from ${HUBSPOT_SCHEMA}.owner o left join ${HUBSPOT_SCHEMA}.owner_team t on t.owner_id = o.owner_id
     group by o.owner_id`
      : `select toString(o.owner_id) as id, any(o.first_name) as first, any(o.last_name) as last, any(o.email) as email, any(o.is_active) as active, '' as teams
     from ${HUBSPOT_SCHEMA}.owner o group by o.owner_id`,
  );
  const out = new Map<string, Owner>();
  for (const r of results) {
    const teams = r.teams ? r.teams.split(",").filter(Boolean) : [];
    const active = r.active === true || r.active === 1;
    const isAe = active && !ae.exclude.includes(r.id) && (ae.include.includes(r.id) || teams.some((t) => ae.teams.includes(t)));
    out.set(r.id, { active, ae: isAe });
    const name = [r.first, r.last].filter(Boolean).join(" ").trim() || null;
    const row = { owner_id: r.id, name, email: r.email, active, team_ids: teams, is_ae: isAe, updated_at: new Date() };
    await db.insertInto("crm_owners").values(row).onConflict((oc) => oc.column("owner_id").doUpdateSet(row)).execute();
  }
  return out;
}

export interface CrmSyncReport {
  companies: number;
  accounts: number;
  matched: number;
  contacted: number;
  owned: number;
  aeOwned: number;
  changed: number;
  byStage: Record<string, number>;
  unmappedStages: string[];
}

const PAGE = 20000;

/** Warehouse DateTime string → epoch ms; HubSpot's empty dates arrive as 1970. */
export function hubspotTime(raw: string | null | undefined): number | null {
  if (!raw || raw.startsWith("1970")) return null;
  const t = Date.parse(raw.replace(" ", "T") + (/Z|[+-]\d\d:?\d\d$/.test(raw) ? "" : "Z"));
  return Number.isNaN(t) ? null : t;
}

const later = (a: number | null | undefined, b: number | null | undefined) => (a ?? 0) >= (b ?? 0) ? a ?? null : b ?? null;

/**
 * Re-derives every account's HubSpot lifecycle stage and last-contacted time from the warehouse
 * (free) and writes only changes. Several matching companies: the most off-limits stage and the
 * most recent contact win.
 */
export async function syncCrmLifecycle(db: Kysely<Database>, graphed: Graphed, opts: { log?: (m: string) => void } = {}): Promise<CrmSyncReport> {
  const log = opts.log ?? (() => {});
  type Row = { id: string; dom: string | null; web: string | null; extra: string | null; stage: string | null; last: string | null; owner: string | null };
  type Hit = { stage: CrmStage | null; last: number | null; owners: string[] };
  const owners = await syncOwners(db, graphed, await aeConfig(db));
  // Several matching companies with different owners: an active AE wins, then any active owner.
  const ownerRank = (id: string) => (owners.get(id)?.ae ? 0 : owners.get(id)?.active ? 1 : 2);
  const byId = new Map<string, Hit>();
  const byDomain = new Map<string, Hit>();
  const merge = (map: Map<string, Hit>, key: string, h: Hit) => {
    const cur = map.get(key);
    map.set(key, cur ? { stage: stricterStage(cur.stage, h.stage), last: later(cur.last, h.last), owners: [...cur.owners, ...h.owners] } : h);
  };
  const unmapped = new Set<string>();
  let companies = 0;
  for (let offset = 0; ; offset += PAGE) {
    await loadHubspotFields(graphed);
    const { results } = await graphed.warehouse.query<Row>(
      `select toString(id) as id, property_domain as dom, property_website as web, ${hf("company", "property_hs_additional_domains")} as extra,
         property_lifecyclestage as stage, toString(property_notes_last_contacted) as last, toString(${hf("company", "property_hubspot_owner_id")}) as owner
       from ${HUBSPOT_SCHEMA}.company
       where coalesce(_fivetran_deleted, false) = false
       order by id limit ${PAGE} offset ${offset}`,
    );
    for (const r of results) {
      const owner = r.owner && /^\d+$/.test(r.owner) ? r.owner : null;
      const h: Hit = { stage: stageFromHubspot(r.stage), last: hubspotTime(r.last), owners: owner ? [owner] : [] };
      if (!h.stage && !h.last && !owner) continue;
      if (h.stage === "other") unmapped.add(String(r.stage));
      merge(byId, r.id, h);
      for (const d of companyDomains(r)) merge(byDomain, d, h);
    }
    companies += results.length;
    log(`hubspot: ${companies} companies read`);
    if (results.length < PAGE) break;
  }
  if (companies < minCompanies()) // clients/hubspot.json: a near-empty read is an outage, not a mass delete
    throw new Error(`only ${companies} HubSpot companies came back from the warehouse — refusing to clear stages`);

  const accounts = await db.selectFrom("accounts").select(["id", "domain", "hosted_store", "crm_company_id", "crm_lifecycle", "crm_last_contacted", "crm_owner_id"]).execute();
  const ids: string[] = [];
  const stages: (string | null)[] = [];
  const lasts: (string | null)[] = [];
  const ownerIds: (string | null)[] = [];
  const byStage: Record<string, number> = {};
  let matched = 0;
  let contacted = 0;
  let owned = 0;
  let aeOwned = 0;
  for (const a of accounts) {
    const hits = [a.crm_company_id ? byId.get(a.crm_company_id) : undefined, byDomain.get(a.domain)];
    // Subdomain aliases (ca.brand.com, wholesale.brand.com) inherit the brand's HubSpot state.
    // Hosted-store subdomains (brand.myshopify.com) are separate businesses and never do.
    if (!a.hosted_store) {
      const labels = a.domain.split(".");
      for (let i = 1; i < labels.length - 1; i++) hits.push(byDomain.get(labels.slice(i).join(".")));
    }
    let stage: CrmStage | null = null;
    let last: number | null = null;
    let owner: string | null = null;
    for (const h of hits) {
      if (!h) continue;
      stage = stricterStage(stage, h.stage);
      last = later(last, h.last);
      for (const o of h.owners) if (!owner || ownerRank(o) < ownerRank(owner)) owner = o;
    }
    if (owner) owned++;
    if (owner && owners.get(owner)?.ae) aeOwned++;
    if (stage) {
      matched++;
      byStage[stage] = (byStage[stage] ?? 0) + 1;
    }
    if (last) contacted++;
    const curLast = a.crm_last_contacted ? new Date(a.crm_last_contacted).getTime() : null;
    if (stage !== a.crm_lifecycle || last !== curLast || owner !== a.crm_owner_id) {
      ids.push(a.id);
      stages.push(stage);
      lasts.push(last ? new Date(last).toISOString() : null);
      ownerIds.push(owner);
    }
  }
  for (let i = 0; i < ids.length; i += 5000) {
    await sql`update accounts a set crm_lifecycle = v.stage, crm_last_contacted = v.last, crm_owner_id = v.owner
      from unnest(${ids.slice(i, i + 5000)}::bigint[], ${stages.slice(i, i + 5000)}::text[], ${lasts.slice(i, i + 5000)}::timestamptz[],
        ${ownerIds.slice(i, i + 5000)}::text[]) as v(id, stage, last, owner)
      where a.id = v.id`.execute(db);
  }
  const report: CrmSyncReport = { companies, accounts: accounts.length, matched, contacted, owned, aeOwned, changed: ids.length, byStage, unmappedStages: [...unmapped] };
  const value = JSON.stringify({ at: new Date().toISOString(), ...report });
  await db.insertInto("app_settings").values({ key: "crm_lifecycle_sync", value }).onConflict((oc) => oc.column("key").doUpdateSet({ value, updated_at: new Date() })).execute();
  log(`accounts: ${matched} of ${accounts.length} with a HubSpot stage, ${contacted} ever contacted, ${owned} owned (${aeOwned} by AEs), ${ids.length} changed`);
  return report;
}
