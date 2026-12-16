import { sql, type Kysely } from "kysely";
import type { Graphed } from "@graphed-inc/sdk";
import type { Database } from "../db/types";
import { companyDomains, hubspotTime } from "./crm-lifecycle";
import { competitors, matchTool, toolSlugs } from "./company";
import { refreshCurrent } from "./current";
import { hcf, hubspotSchema, loadHubspotFields, hf } from "./hubspot";

// HubSpot deal property competitor_used → the account's competitor tech and a win-back state.
// Free (warehouse), run by crm-daily after the lifecycle sync. Competitors come from clients/company.json.
//
//   lost or open deal naming a tool   → tech_<tool> = confirmed (a rep heard it on a call)
//   won deal naming a tool            → they switched from it to us, so no tech_<tool>
//   latest closed-lost deal           → crm_lost_to / crm_lost_at (competitors plus the alternatives: manual, in_house, agency, …)
//   competitor_renewal_date           → crm_competitor_renewal (rep-entered, rare)
//
// Per (account, tool) the newest deal decides, so a later win cancels an earlier loss.

const HUBSPOT_SCHEMA = hubspotSchema();
const SOURCE = "hubspot_deals";
// A rep-logged tool must beat a storefront scan's no-match (provider, 50), so this sits at the
// curated-import level rather than provider level.
const PRECEDENCE = 60;
/** Where a lost deal can go: the competitors and alternatives in clients/company.json (read when this module loads). */
export const LOST_TO_VALUES = toolSlugs() as [string, ...string[]];
export type LostTo = string;

/** HubSpot's competitor_used option → our slug ("Rival Co" → rivalco); null for none/unknown/other. */
export function lostToSlug(raw: string | null | undefined): LostTo | null {
  const v = matchTool(raw);
  return v && toolSlugs().includes(v) ? v : null;
}
const isCompetitor = (slug: string) => competitors().some((c) => c.key === slug);

export interface DealSyncReport {
  deals: number;
  accountsMatched: number;
  techObservations: { added: number; retired: number };
  lostTo: Record<string, number>;
  withRenewal: number;
  changed: number;
}

type Deal = { slug: LostTo; outcome: "lost" | "won" | "open"; at: number; renewal: number | null };

const truthy = (v: unknown) => v === true || v === 1 || v === "1" || v === "true";
const ymd = (t: number) => new Date(t).toISOString().slice(0, 10);

export async function syncDealCompetitors(db: Kysely<Database>, graphed: Graphed, opts: { log?: (m: string) => void } = {}): Promise<DealSyncReport> {
  const log = opts.log ?? (() => {});
  type Row = {
    deal: string; comp: string | null; lost: unknown; won: unknown; lost_at: string | null; won_at: string | null; close: string | null;
    renewal: string | null; company: string; dom: string | null; web: string | null; extra: string | null;
  };
  await loadHubspotFields(graphed);
  const { results } = await graphed.warehouse.query<Row>(
    `select toString(d.deal_id) as deal, ${hcf("deal", "competitor_used", "d.")} as comp,
       d.property_hs_is_closed_lost as lost, d.property_hs_is_closed_won as won,
       toString(d.property_hs_v_2_date_entered_closedlost) as lost_at, toString(d.property_hs_v_2_date_entered_closedwon) as won_at,
       toString(d.property_closedate) as close, toString(${hcf("deal", "competitor_renewal_date", "d.")}) as renewal,
       toString(c.id) as company, c.property_domain as dom, c.property_website as web, ${hf("company", "property_hs_additional_domains", "c.")} as extra
     from ${HUBSPOT_SCHEMA}.deal d
     join (select distinct deal_id, company_id from ${HUBSPOT_SCHEMA}.deal_company) dc on dc.deal_id = d.deal_id
     join ${HUBSPOT_SCHEMA}.company c on c.id = dc.company_id
     where coalesce(d._fivetran_deleted, false) = false and coalesce(c._fivetran_deleted, false) = false
       and ${hcf("deal", "competitor_used", "d.")} is not null and ${hcf("deal", "competitor_used", "d.")} <> ''`,
  );
  const now = Date.now();
  const byId = new Map<string, Deal[]>();
  const byDomain = new Map<string, Deal[]>();
  const push = (map: Map<string, Deal[]>, key: string, d: Deal) => map.set(key, [...(map.get(key) ?? []), d]);
  const deals = new Set<string>();
  for (const r of results) {
    const slug = lostToSlug(r.comp);
    if (!slug) continue;
    deals.add(r.deal);
    const outcome = truthy(r.lost) ? "lost" : truthy(r.won) ? "won" : "open";
    // Lost deals can carry a future close date (the rep's expected date was never updated), so the
    // stage-entry time wins, and nothing is ever dated after today.
    const at = outcome === "open" ? now : Math.min(now, (outcome === "lost" ? hubspotTime(r.lost_at) : hubspotTime(r.won_at)) ?? hubspotTime(r.close) ?? now);
    const d: Deal = { slug, outcome, at, renewal: hubspotTime(r.renewal) };
    push(byId, r.company, d);
    for (const dom of companyDomains(r)) push(byDomain, dom, d);
  }
  log(`hubspot: ${deals.size} deals name a tool we track (${results.length} deal-company rows)`);

  const accounts = await db
    .selectFrom("accounts")
    .select(["id", "domain", "hosted_store", "crm_company_id", "crm_lost_to", "crm_lost_at", "crm_competitor_renewal"])
    .execute();
  const wantTech = new Map<string, { accountId: string; comp: string; day: string }>(); // key account|comp|day
  const ids: string[] = [];
  const lostTo: (string | null)[] = [];
  const lostAt: (string | null)[] = [];
  const renewals: (string | null)[] = [];
  const counts: Record<string, number> = {};
  let matched = 0;
  let withRenewal = 0;
  for (const a of accounts) {
    const found = new Set<Deal>();
    const add = (list?: Deal[]) => list?.forEach((d) => found.add(d)); // a deal reached by id and domain counts once
    if (a.crm_company_id) add(byId.get(a.crm_company_id));
    add(byDomain.get(a.domain));
    // Subdomain aliases inherit the brand's deals; hosted-store subdomains are separate businesses.
    if (!a.hosted_store) {
      const labels = a.domain.split(".");
      for (let i = 1; i < labels.length - 1; i++) add(byDomain.get(labels.slice(i).join(".")));
    }
    let lost: Deal | null = null;
    let renewal: number | null = null;
    const latestByTool = new Map<LostTo, Deal>();
    for (const d of found) {
      if (d.outcome === "lost" && (!lost || d.at > lost.at)) lost = d;
      if (d.outcome !== "won" && d.renewal && (!renewal || d.renewal > renewal)) renewal = d.renewal;
      const cur = latestByTool.get(d.slug);
      if (!cur || d.at > cur.at) latestByTool.set(d.slug, d);
    }
    if (found.size) matched++;
    for (const [slug, d] of latestByTool) {
      if (d.outcome === "won" || !isCompetitor(slug)) continue;
      const day = ymd(d.at);
      wantTech.set(`${a.id}|${slug}|${day}`, { accountId: a.id, comp: slug, day });
    }
    const next = { to: lost?.slug ?? null, at: lost ? ymd(lost.at) : null, renewal: renewal ? ymd(renewal) : null };
    if (next.to) counts[next.to] = (counts[next.to] ?? 0) + 1;
    if (next.renewal) withRenewal++;
    const day = (v: Date | null) => (v ? new Date(v).toISOString().slice(0, 10) : null);
    if (next.to !== a.crm_lost_to || next.at !== day(a.crm_lost_at) || next.renewal !== day(a.crm_competitor_renewal)) {
      ids.push(a.id);
      lostTo.push(next.to);
      lostAt.push(next.at);
      renewals.push(next.renewal);
    }
  }
  if (deals.size === 0) throw new Error("no HubSpot deals with a competitor came back from the warehouse — refusing to clear win-back state");

  for (let i = 0; i < ids.length; i += 5000) {
    await sql`update accounts a set crm_lost_to = v.lost_to, crm_lost_at = v.lost_at, crm_competitor_renewal = v.renewal
      from unnest(${ids.slice(i, i + 5000)}::bigint[], ${lostTo.slice(i, i + 5000)}::text[], ${lostAt.slice(i, i + 5000)}::date[],
        ${renewals.slice(i, i + 5000)}::date[]) as v(id, lost_to, lost_at, renewal)
      where a.id = v.id`.execute(db);
  }

  // tech_* observations: add what's new, retire what no deal supports any more (status rejected keeps the history).
  const existing = await db
    .selectFrom("observations")
    .select(["id", "account_id", "field_key", sql<string>`to_char(event_date, 'YYYY-MM-DD')`.as("day")])
    .where("source_name", "=", SOURCE)
    .where("status", "=", "active")
    .execute();
  const have = new Set(existing.map((o) => `${o.account_id}|${o.field_key.slice(5)}|${o.day}`));
  const retire = existing.filter((o) => !wantTech.has(`${o.account_id}|${o.field_key.slice(5)}|${o.day}`));
  const add = [...wantTech.entries()].filter(([k]) => !have.has(k)).map(([, v]) => v);
  for (let i = 0; i < add.length; i += 2000) {
    await db
      .insertInto("observations")
      .values(add.slice(i, i + 2000).map((t) => ({
        account_id: t.accountId,
        field_key: `tech_${t.comp}`,
        value: JSON.stringify("confirmed"),
        source_kind: "curated_import",
        source_name: SOURCE,
        precedence: PRECEDENCE,
        observed_at: new Date(`${t.day}T12:00:00Z`),
        event_date: t.day,
        date_basis: "event",
        confidence: "confirmed",
        method: "HubSpot deal property competitor_used on a lost or open deal",
      })))
      .execute();
  }
  if (retire.length) await db.updateTable("observations").set({ status: "rejected" }).where("id", "in", retire.map((o) => o.id)).execute();
  const touched = [...new Set([...add.map((t) => t.accountId), ...retire.map((o) => o.account_id)])];
  for (let i = 0; i < touched.length; i += 5000) await refreshCurrent(db, touched.slice(i, i + 5000));

  const report: DealSyncReport = {
    deals: deals.size, accountsMatched: matched, techObservations: { added: add.length, retired: retire.length }, lostTo: counts, withRenewal, changed: ids.length,
  };
  const value = JSON.stringify({ at: new Date().toISOString(), ...report });
  await db.insertInto("app_settings").values({ key: "crm_deal_competitor_sync", value }).onConflict((oc) => oc.column("key").doUpdateSet({ value, updated_at: new Date() })).execute();
  log(`accounts: ${matched} matched a deal, ${Object.values(counts).reduce((s, n) => s + n, 0)} lost to a named tool, ${add.length} tech observations added, ${retire.length} retired, ${ids.length} changed`);
  return report;
}
