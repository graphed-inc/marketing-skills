import { sql, type Kysely } from "kysely";
import type { Graphed } from "@graphed-inc/sdk";
import type { Database } from "../db/types";
import { companyDomains } from "./crm-lifecycle";
import { normalizeDomain } from "./normalize";
import { hubspotSchema, loadHubspotFields, hf } from "./hubspot";
import { buyerFunctionWords, buyerTitles, matchBuyerTitle } from "./buyer-titles";

// Job-change signals for the buyer titles ("money titles": the people who own the decision, clients/company.json
// buyer_titles, matched in buyer-titles.ts).
//
// GetLeads (Graphed Tools, ~0.0001 credits a contact, i.e. effectively free) returns current people with those titles at
// a list of domains with `role_start_date` (month precision, from LinkedIn) and often a work email. Two signals:
//
//   sweepMoneyTitles   every active TAM account, 200 domains a call, re-checked weekly. A buyer-title person who
//                      started in the last year → contacts row + money_hire_{name,title,start}. Dated, unlike an
//                      imported, undated "new leader" flag.
//   checkChampions     buying-team contacts at OUR CUSTOMERS (HubSpot, with a LinkedIn URL), looked up by profile
//                      monthly. Someone now at a different company → champion_moves; the new company gets
//                      champion_* columns, or is queued for the ICP gate when it isn't in the TAM yet.

type DB = Kysely<Database>;
const HS = hubspotSchema();
/** The configured buyer titles GetLeads searches for (founder-like titles have their own sweep). */
export const SEARCH_TITLES: string[] = buyerTitles().map((b) => b.title);
export const DAY = 86400000;

/** The buyer-title key a job title matches (e.g. "vp_marketing"), or null. */
export function moneyBucket(title: string | null | undefined): string | null {
  return matchBuyerTitle(title)?.key ?? null;
}

/** contacts.role_bucket for a moneyBucket() key: every buyer title is stored as "buyer". */
export const ROLE_BUCKET: Record<string, string> = new Proxy({} as Record<string, string>, { get: (_t, k) => (typeof k === "string" ? "buyer" : undefined) });
const bucketRank = (bucket: string) => buyerTitles().find((b) => b.key === bucket)?.rank ?? 0;

export type GlContact = {
  full_name?: string; current_title?: string; company_domain?: string; current_employer?: string; current_employer_website?: string;
  role_start_date?: string | null; work_email?: string; email_status?: string; linkedin_url?: string; contact_country?: string;
};

export async function getleads(graphed: Graphed, body: Record<string, unknown>): Promise<GlContact[] | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const run = await graphed.tools.start("getleads:contacts.search", body);
      const done = await graphed.tools.wait(run.id, { timeoutSeconds: 120 });
      if (done.status !== "ready") throw new Error(String(done.status));
      const res = (await graphed.tools.downloadResult(run.id)) as { contacts?: GlContact[] };
      return res.contacts ?? [];
    } catch {
      await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)));
    }
  }
  return null;
}

/** GetLeads dates come as YYYY-MM-DD or YYYY-MM; returns YYYY-MM-DD or null. */
export function startDate(raw: string | null | undefined): string | null {
  const m = /^(\d{4})-(\d{2})(?:-(\d{2}))?/.exec(raw ?? "");
  if (!m || m[2] === "00") return null;
  return `${m[1]}-${m[2]}-${m[3] && m[3] !== "00" ? m[3] : "01"}`;
}

export function normalizeLinkedin(url: string | null | undefined): string | null {
  const m = /linkedin\.com\/in\/([^/?#\s]+)/i.exec(url ?? "");
  return m ? `https://www.linkedin.com/in/${decodeURIComponent(m[1]).toLowerCase()}` : null;
}

export async function setState(db: DB, key: string, value: unknown) {
  const v = JSON.stringify(value);
  await db.insertInto("app_settings").values({ key, value: v }).onConflict((oc) => oc.column("key").doUpdateSet({ value: v, updated_at: new Date() })).execute();
}

// ---- new money-title hires --------------------------------------------------------------------------------

export async function sweepMoneyTitles(db: DB, graphed: Graphed, opts: { maxDomains?: number; staleDays?: number; concurrency?: number; log?: (m: string) => void } = {}): Promise<{ domains: number; calls: number; failedCalls: number; people: number; hires: number; accountsWithHire: number }> {
  const log = opts.log ?? (() => {});
  const out = { domains: 0, calls: 0, failedCalls: 0, people: 0, hires: 0, accountsWithHire: 0 };
  if (!graphed.isConfigured()) return out;
  if (!SEARCH_TITLES.length) {
    log("money titles: no buyer_titles in clients/company.json, nothing to search");
    return out;
  }
  const rows = await db.selectFrom("accounts").select(["id", "domain", "aliases"])
    .where("tam_status", "=", "active").where("hosted_store", "=", false)
    .where((eb) => eb.or([eb("money_titles_checked_at", "is", null), eb("money_titles_checked_at", "<", new Date(Date.now() - (opts.staleDays ?? 7) * DAY))]))
    .orderBy(sql`money_titles_checked_at nulls first`).orderBy(sql`revenue_annual_usd desc nulls last`)
    .limit(opts.maxDomains ?? 30000).execute();
  const batches: (typeof rows)[] = [];
  for (let i = 0; i < rows.length; i += 200) batches.push(rows.slice(i, i + 200));
  let next = 0;
  const worker = async () => {
    while (next < batches.length) {
      const batch = batches[next++];
      const byDomain = new Map<string, string>();
      for (const a of batch) { byDomain.set(a.domain, String(a.id)); for (const al of a.aliases ?? []) byDomain.set(al, String(a.id)); }
      const people = await getleads(graphed, { domains: batch.map((a) => a.domain), jobTitles: SEARCH_TITLES, limit: 3000, maxPerCompany: 15 });
      out.calls++;
      if (!people) { out.failedCalls++; continue; }
      const gone = new Set((await db.selectFrom("contact_departures").select(["account_id", "linkedin_url"]).where("account_id", "in", batch.map((a) => String(a.id))).execute()).map((d) => `${d.account_id}|${d.linkedin_url}`));
      const best = new Map<string, { name: string; title: string; start: string; rank: number }>();
      for (const p of people) {
        const bucket = moneyBucket(p.current_title);
        const n = normalizeDomain(p.company_domain ?? p.current_employer_website ?? "");
        const accountId = n.ok ? byDomain.get(n.domain) : undefined;
        const li = normalizeLinkedin(p.linkedin_url);
        if (!bucket || !accountId || !li) continue;
        if (gone.has(`${accountId}|${li}`)) continue; // they left this account (contact_departures); a stale index must not re-add them
        out.people++;
        const start = startDate(p.role_start_date);
        await sql`insert into contacts (account_id, full_name, title, role_bucket, work_email, linkedin_url, source, email_status, employment_start, employment_start_basis)
          values (${accountId}, ${p.full_name ?? null}, ${p.current_title ?? null}, ${ROLE_BUCKET[bucket]}, ${p.work_email || null}, ${li}, 'getleads',
            ${p.email_status ? p.email_status.toLowerCase() : null}, ${start}, ${start ? "reported_month" : null})
          on conflict (account_id, linkedin_url) where linkedin_url is not null do update set full_name = excluded.full_name, title = excluded.title,
            role_bucket = excluded.role_bucket, work_email = coalesce(excluded.work_email, contacts.work_email), email_status = coalesce(excluded.email_status, contacts.email_status),
            employment_start = excluded.employment_start, employment_start_basis = excluded.employment_start_basis, updated_at = now()`.execute(db);
        if (start && Date.now() - Date.parse(`${start}T00:00:00Z`) <= 365 * DAY) {
          out.hires++;
          const cur = best.get(accountId);
          const rank = bucketRank(bucket);
          // Newest start wins; on the same month, the title listed first in buyer_titles wins.
          if (!cur || start > cur.start || (start === cur.start && rank > cur.rank)) best.set(accountId, { name: p.full_name ?? "", title: p.current_title ?? "", start, rank });
        }
      }
      const ids = batch.map((a) => String(a.id));
      const hire = ids.map((id) => best.get(id) ?? null);
      await sql`update accounts a set money_hire_name = v.name, money_hire_title = v.title, money_hire_start = v.start, money_titles_checked_at = now()
        from unnest(${ids}::bigint[], ${hire.map((h) => h?.name ?? null)}::text[], ${hire.map((h) => h?.title ?? null)}::text[], ${hire.map((h) => h?.start ?? null)}::date[]) as v(id, name, title, start)
        where a.id = v.id`.execute(db);
      out.domains += batch.length;
      out.accountsWithHire += best.size;
      if (out.calls % 25 === 0) log(`money titles: ${out.domains}/${rows.length} domains, ${out.people} people, ${out.accountsWithHire} accounts with a hire in the last year`);
    }
  };
  await Promise.all(Array.from({ length: opts.concurrency ?? 3 }, worker));
  await setState(db, "money_titles_sweep", { at: new Date().toISOString(), ...out });
  log(`money titles: ${out.domains} domains in ${out.calls} calls (${out.failedCalls} failed), ${out.people} buyer-title people, ${out.accountsWithHire} accounts with a hire in the last year`);
  return out;
}

// ---- customer champions who moved ------------------------------------------------------------------------

// Warehouse-side prefilter on the job title (re2 regex); the exact check is moneyBucket() on their new title.
// Built from clients/company.json buyer_titles: plain lowercase words only, and sent as a query parameter.
const buyerTitleRegex = () => buyerFunctionWords().filter((w) => /^[a-z]+$/.test(w)).join("|") || "^$";

export async function checkChampions(db: DB, graphed: Graphed, opts: { staleDays?: number; concurrency?: number; log?: (m: string) => void } = {}): Promise<{ contacts: number; checked: number; moved: number; newMoves: number; inTam: number; queued: number }> {
  const log = opts.log ?? (() => {});
  const out = { contacts: 0, checked: 0, moved: 0, newMoves: 0, inTam: 0, queued: 0 };
  if (!graphed.isConfigured()) return out;
  type Row = { email: string | null; first: string | null; last: string | null; title: string | null; li: string | null; cid: string; cname: string | null; dom: string | null; web: string | null; extra: string | null };
  await loadHubspotFields(graphed);
  const { results } = await graphed.warehouse.query<Row>(
    `select lower(ct.property_email) as email, ct.property_firstname as first, ct.property_lastname as last, ct.property_jobtitle as title,
       ct.property_hs_linkedin_url as li, toString(c.id) as cid, c.property_name as cname, c.property_domain as dom, c.property_website as web, ${hf("company", "property_hs_additional_domains", "c.")} as extra
     from ${HS}.contact ct
     join (select distinct contact_id, company_id from ${HS}.contact_company) cc on cc.contact_id = ct.id
     join ${HS}.company c on c.id = cc.company_id
     where coalesce(ct._fivetran_deleted, false) = false and coalesce(c._fivetran_deleted, false) = false
       and lower(c.property_lifecyclestage) = 'customer' and coalesce(ct.property_hs_linkedin_url, '') != ''
       and match(lower(ct.property_jobtitle), %(titles)s)`,
    { titles: buyerTitleRegex() },
  );
  const people = new Map<string, Row & { domains: string[] }>();
  for (const r of results) {
    const li = normalizeLinkedin(r.li);
    if (!li) continue;
    const cur = people.get(li);
    people.set(li, { ...r, domains: [...new Set([...(cur?.domains ?? []), ...companyDomains(r)])] });
  }
  out.contacts = people.size;
  const seen = new Map((await db.selectFrom("champion_moves").select(["linkedin_url", "checked_at", "status"]).execute()).map((r) => [r.linkedin_url, r]));
  const stale = Date.now() - (opts.staleDays ?? 28) * DAY;
  const todo = [...people.entries()].filter(([li]) => !seen.has(li) || new Date(seen.get(li)!.checked_at).getTime() < stale);
  const accounts = new Map((await db.selectFrom("accounts").select(["id", "domain"]).execute()).map((a) => [a.domain, String(a.id)]));
  let next = 0;
  const worker = async () => {
    while (next < todo.length) {
      const [li, p] = todo[next++];
      try { await checkOne(li, p); } catch (e) { log(`champions: ${li} failed: ${(e as Error).message.slice(0, 200)}`); }
    }
  };
  const checkOne = async (li: string, p: Row & { domains: string[] }) => {
    {
      const found = await getleads(graphed, { filters: { linkedin_url: li }, limit: 1 });
      if (found === null) return;
      out.checked++;
      const g = found[0];
      const n = normalizeDomain(g?.company_domain || g?.current_employer_website || "");
      const sameName = !!g?.current_employer && !!p.cname && g.current_employer.toLowerCase().replace(/[^a-z0-9]/g, "").includes(p.cname.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 8));
      const moved = !!g && n.ok && !p.domains.some((d) => d === n.domain || d.endsWith(`.${n.domain}`) || n.domain.endsWith(`.${d}`)) && !sameName;
      // A move counts when they still hold a buyer title and started in the last 18 months; other moves are kept
      // as "moved_other" for the record.
      const startDay = startDate(g?.role_start_date);
      const start = startDay ? Date.parse(startDay) : null;
      const qualifies = moved && !!moneyBucket(g?.current_title) && start !== null && Date.now() - start <= 548 * DAY;
      const status = !g || !n.ok ? "unknown" : qualifies ? "moved" : moved ? "moved_other" : "same";
      const prev = seen.get(li);
      const accountId = moved ? accounts.get((n as { domain: string }).domain) ?? null : null;
      const row = {
        linkedin_url: li, full_name: [p.first, p.last].filter(Boolean).join(" ") || g?.full_name || null, old_title: p.title, old_company_id: p.cid, old_company_name: p.cname,
        old_domain: p.domains[0] ?? null, new_domain: n.ok ? n.domain : null, new_company_name: g?.current_employer ?? null, new_title: g?.current_title ?? null,
        new_start: startDay, work_email: g?.work_email || null,
        account_id: accountId, status, checked_at: new Date(), detected_at: qualifies && prev?.status !== "moved" ? new Date() : undefined,
      };
      await db.insertInto("champion_moves").values({ ...row, detected_at: row.detected_at ?? null }).onConflict((oc) => oc.column("linkedin_url").doUpdateSet({ ...row })).execute();
      if (qualifies) {
        out.moved++;
        if (prev?.status !== "moved") out.newMoves++;
        if (!accountId) {
          // Not in the TAM: the ICP gate decides (prospect-sources.ts, source "champion").
          const r = await sql`insert into prospect_candidates (domain, source, source_ref)
            values (${(n as { domain: string }).domain}, 'champion', ${JSON.stringify({ name: row.full_name, title: row.new_title, from: p.cname })}::jsonb)
            on conflict (domain) do nothing`.execute(db);
          out.queued += Number(r.numAffectedRows ?? 0);
        }
      }
    }
  };
  await Promise.all(Array.from({ length: opts.concurrency ?? 4 }, worker));

  // Candidates queued by moves that no longer qualify are withdrawn before the gate sees them.
  await sql`delete from prospect_candidates where source = 'champion' and gate_status = 'pending'
    and domain not in (select new_domain from champion_moves where status = 'moved' and new_domain is not null)`.execute(db);
  // Re-link moves to accounts that reached the TAM since, then rewrite the champion_* columns.
  await sql`update champion_moves m set account_id = a.id from accounts a where m.status = 'moved' and a.domain = m.new_domain and m.account_id is distinct from a.id`.execute(db);
  await sql`update accounts set champion_name = null, champion_title = null, champion_from = null, champion_start = null where champion_name is not null`.execute(db);
  const r = await sql`update accounts a set champion_name = m.full_name, champion_title = m.new_title, champion_from = m.old_company_name, champion_start = m.new_start
    from (select distinct on (account_id) * from champion_moves where status = 'moved' and account_id is not null order by account_id, new_start desc nulls last) m
    where a.id = m.account_id`.execute(db);
  out.inTam = Number(r.numAffectedRows ?? 0);
  await setState(db, "champion_check", { at: new Date().toISOString(), ...out });
  log(`champions: ${out.contacts} customer buying-team contacts, ${out.checked} checked, ${out.moved} moved (${out.newMoves} new), ${out.inTam} accounts in the TAM, ${out.queued} queued for the gate`);
  return out;
}
