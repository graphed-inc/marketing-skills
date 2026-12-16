import { sql, type Kysely } from "kysely";
import type { Graphed } from "@graphed-inc/sdk";
import type { Database } from "../db/types";
import { companyDomains, hubspotTime } from "./crm-lifecycle";
import { refreshWhyNow } from "./priority";
import { extractIntegrationGaps, parseIntegrationGaps, parseShipped, SHIPPED_SETTING, type ShippedIntegration } from "./integrations";
import { hcf, hubspotSchema, loadHubspotFields, hf } from "./hubspot";

// accounts.integration_gaps from two free sources, run by crm-daily after the deal sync:
//   (a) the HubSpot deal property clients/hubspot.json fields.missing_integration on any deal that is not closed-won
//   (b) the real lost reason: lost_reason_detail + lost_revisit_when when lost_reason is integration_missing or feature_gap
// No model, no spend. The whole column is recomputed each run, so it is idempotent and a corrected deal field
// clears a stale gap. Joins follow the two-equi-join rule (by company id and by domain in memory, never
// `domain = x or x = any(aliases)` in SQL).

const HUBSPOT_SCHEMA = hubspotSchema();
const truthy = (v: unknown) => v === true || v === 1 || v === "1" || v === "true";

export interface GapSyncReport {
  deals: number;
  dealsWithGap: number;
  accountsFromDeals: number;
  accountsFromLostReason: number;
  accountsWithGap: number;
  changed: number;
  unparsed: string[];
}

export async function syncIntegrationGaps(db: Kysely<Database>, graphed: Graphed, opts: { log?: (m: string) => void } = {}): Promise<GapSyncReport> {
  const log = opts.log ?? (() => {});
  type Row = {
    deal: string; field: string; won: unknown; lost: unknown; lost_at: string | null; close: string | null; created: string | null;
    company: string; dom: string | null; web: string | null; extra: string | null;
  };
  await loadHubspotFields(graphed);
  const { results } = await graphed.warehouse.query<Row>(
    `select toString(d.deal_id) as deal, ${hcf("deal", "missing_integration", "d.")} as field,
       d.property_hs_is_closed_won as won, d.property_hs_is_closed_lost as lost,
       toString(d.property_hs_v_2_date_entered_closedlost) as lost_at, toString(d.property_closedate) as close, toString(d.property_createdate) as created,
       toString(c.id) as company, c.property_domain as dom, c.property_website as web, ${hf("company", "property_hs_additional_domains", "c.")} as extra
     from ${HUBSPOT_SCHEMA}.deal d
     join (select distinct deal_id, company_id from ${HUBSPOT_SCHEMA}.deal_company) dc on dc.deal_id = d.deal_id
     join ${HUBSPOT_SCHEMA}.company c on c.id = dc.company_id
     where coalesce(d._fivetran_deleted, false) = false and coalesce(c._fivetran_deleted, false) = false
       and ${hcf("deal", "missing_integration", "d.")} is not null and ${hcf("deal", "missing_integration", "d.")} <> ''`,
  );
  if (results.length === 0) throw new Error("no HubSpot deals with an integration-missing value came back from the warehouse; refusing to clear integration gaps");

  type Hit = { slugs: string[]; at: number };
  const now = Date.now();
  const byId = new Map<string, Hit[]>();
  const byDomain = new Map<string, Hit[]>();
  const push = (m: Map<string, Hit[]>, k: string, h: Hit) => m.set(k, [...(m.get(k) ?? []), h]);
  const dealsWithGap = new Set<string>();
  const unparsed = new Set<string>();
  for (const r of results) {
    if (truthy(r.won)) continue; // a customer got what they needed another way
    const { slugs, unparsed: u } = parseIntegrationGaps(r.field, { structured: true });
    if (u) unparsed.add(u);
    if (!slugs.length) continue;
    dealsWithGap.add(r.deal);
    const at = Math.min(now, (truthy(r.lost) ? hubspotTime(r.lost_at) : null) ?? hubspotTime(r.close) ?? hubspotTime(r.created) ?? now);
    const hit: Hit = { slugs, at };
    push(byId, r.company, hit);
    for (const dom of companyDomains(r)) push(byDomain, dom, hit);
  }

  const accounts = await db
    .selectFrom("accounts")
    .select(["id", "domain", "hosted_store", "crm_company_id", "lost_reason", "lost_reason_detail", "lost_revisit_when", "lost_reason_at", "crm_lost_at", "integration_gaps", "integration_gap_at"])
    .execute();

  const ids: string[] = [];
  const gapText: string[] = [];
  const gapAt: (string | null)[] = [];
  let fromDeals = 0;
  let fromLost = 0;
  let withGap = 0;
  for (const a of accounts) {
    const found = new Set<Hit>();
    const add = (l?: Hit[]) => l?.forEach((h) => found.add(h));
    if (a.crm_company_id) add(byId.get(a.crm_company_id));
    add(byDomain.get(a.domain));
    if (!a.hosted_store) {
      const labels = a.domain.split(".");
      for (let i = 1; i < labels.length - 1; i++) add(byDomain.get(labels.slice(i).join(".")));
    }
    const slugs = new Set<string>();
    let at = 0;
    for (const h of found) {
      h.slugs.forEach((s) => slugs.add(s));
      at = Math.max(at, h.at);
    }
    if (slugs.size) fromDeals++;
    if (a.lost_reason === "integration_missing" || a.lost_reason === "feature_gap") {
      const named = extractIntegrationGaps(`${a.lost_reason_detail ?? ""}. ${a.lost_revisit_when ?? ""}`);
      if (named.length) {
        fromLost++;
        named.forEach((s) => slugs.add(s));
        const t = a.lost_reason_at ?? a.crm_lost_at;
        if (t) at = Math.max(at, new Date(t).getTime());
      }
    }
    const next = [...slugs].sort();
    const nextAt = next.length ? (at ? new Date(at).toISOString() : null) : null;
    if (next.length) withGap++;
    const cur = [...(a.integration_gaps ?? [])].sort();
    const curAt = a.integration_gap_at ? new Date(a.integration_gap_at).toISOString() : null;
    if (next.join(",") !== cur.join(",") || nextAt !== curAt) {
      ids.push(a.id);
      gapText.push(next.join(","));
      gapAt.push(nextAt);
    }
  }
  for (let i = 0; i < ids.length; i += 5000) {
    await sql`update accounts a set integration_gaps = coalesce(string_to_array(nullif(v.g, ''), ','), '{}'::text[]), integration_gap_at = v.at
      from unnest(${ids.slice(i, i + 5000)}::bigint[], ${gapText.slice(i, i + 5000)}::text[], ${gapAt.slice(i, i + 5000)}::timestamptz[]) as v(id, g, at)
      where a.id = v.id`.execute(db);
  }
  const report: GapSyncReport = {
    deals: results.length, dealsWithGap: dealsWithGap.size, accountsFromDeals: fromDeals, accountsFromLostReason: fromLost, accountsWithGap: withGap, changed: ids.length, unparsed: [...unparsed].slice(0, 20),
  };
  const value = JSON.stringify({ at: new Date().toISOString(), ...report });
  await db.insertInto("app_settings").values({ key: "crm_integration_gap_sync", value }).onConflict((oc) => oc.column("key").doUpdateSet({ value, updated_at: new Date() })).execute();
  log(`integration gaps: ${withGap} accounts (${fromDeals} from deals, ${fromLost} from lost reasons), ${ids.length} changed, ${unparsed.size} unparsed values`);
  return report;
}

// ---- shipped registry ------------------------------------------------------------------------------------------

export async function readShipped(db: Kysely<Database>): Promise<ShippedIntegration[]> {
  const row = await db.selectFrom("app_settings").select("value").where("key", "=", SHIPPED_SETTING).executeTakeFirst();
  return parseShipped(row?.value);
}

export async function writeShipped(db: Kysely<Database>, list: ShippedIntegration[]): Promise<void> {
  const value = JSON.stringify(parseShipped(list));
  await db.insertInto("app_settings").values({ key: SHIPPED_SETTING, value }).onConflict((oc) => oc.column("key").doUpdateSet({ value, updated_at: new Date() })).execute();
  await refreshWhyNow(db, { onlyIntegrationGaps: true }); // the why_now sort and /top read the stored score (2026-11-16)
}

// ---- demand table ----------------------------------------------------------------------------------------------

export interface IntegrationDemand {
  slug: string;
  asked: number; //  accounts that asked for it
  lost: number; //   of those, lost for a missing integration (real lost reason)
  last_at: Date | null;
  shipped_at: string | null;
}

export async function integrationDemand(db: Kysely<Database>): Promise<IntegrationDemand[]> {
  const [rows, shipped] = await Promise.all([
    sql<{ slug: string; asked: number; lost: number; last_at: Date | null }>`
      select g as slug, count(*)::int as asked, count(*) filter (where lost_reason = 'integration_missing')::int as lost, max(integration_gap_at) as last_at
      from accounts, unnest(integration_gaps) g group by g order by 2 desc, 1`.execute(db),
    readShipped(db),
  ]);
  const at = new Map(shipped.map((s) => [s.slug, s.shipped_at]));
  const out: IntegrationDemand[] = rows.rows.map((r) => ({ ...r, shipped_at: at.get(r.slug) ?? null }));
  // A shipped integration nobody has asked for yet still shows, so the registry is visible next to the demand.
  for (const s of shipped) if (!out.some((r) => r.slug === s.slug)) out.push({ slug: s.slug, asked: 0, lost: 0, last_at: null, shipped_at: s.shipped_at });
  return out;
}
