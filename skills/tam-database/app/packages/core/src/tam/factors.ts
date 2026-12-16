import { createHash } from "node:crypto";
import { sql, type Insertable, type Kysely } from "kysely";
import { z } from "zod";
import type { Graphed } from "@graphed-inc/sdk";
import { envSlice } from "../config";
import type { Database } from "../db/types";
import { CRM_STAGE_LABEL, stageFromHubspot } from "./crm-lifecycle";
import { refreshCurrent } from "./current";
import { normalizeDomain } from "./normalize";
import { blockedDomains } from "./factors-lists";
import { hubspotSchema } from "./hubspot";
import { appPaths, company, companySite, hostSurface, type CompanyConfig } from "./company";

// Factors.ai website/app intent → the TAM (optional: needs a Factors project on your site).
//
//   report    the "TAM Feed – Sessions" saved report, one ET day per pull, finds every domain
//             that visited. Its counts are Factors' unique-combination rows, not true sessions,
//             so it is used for discovery and the gate's engagement floor only.
//   journey   GET api.factors.ai/open/v1/account/{domain}/journey: every session, page view and
//             form submit with timestamps. The source of all rollups. A 404 means Factors has no
//             account journey for the domain (its Factors page would be empty).
//   rollups   factors_domains, recomputed from web_events; web (your site) and app (your product's
//             hosts) are kept apart, dev/staging/admin traffic is internal (clients/company.json).
//
// Only counts and hashed visitor ids are stored — never visitor names or emails.

type DB = Kysely<Database>;

export const REPORT_ID = "9U5e5Amo3kTphGeNYPUj5gw87mAr1793746954RfXcu27tZkKkaFDRRRgWJG";
export const REPORT_PREFIX = "factors/report/";
const HUBSPOT_SCHEMA = hubspotSchema();

// ---- URL classification ------------------------------------------------------------

export type Surface = "web" | "app" | "internal" | "other";

// Every paid landing page (/ads/…) is high intent, comparison and pricing ads most of all.
export const HIGH_INTENT = ["pricing", "demo", "compare", "signup", "compare_ad", "ads_lp"] as const;
/** Intent-score weight of the strongest page class seen on a day (anything else counts 1). */
export const PAGE_WEIGHT: Record<string, number> = {
  pricing: 3, demo: 3, compare: 3, signup: 3, compare_ad: 3, ads_lp: 2,
  product: 1.5, integrations: 1.5, solutions: 1.5, customers: 1.5, prospect_guide: 1.5,
};
/** Bump when the page rules / app paths change: the daily run re-classifies stored events once. */
export const CLASSIFY_VERSION = 3;
export const PAGE_CLASSES = [
  "pricing", "demo", "compare", "signup", "product", "integrations", "solutions", "customers", "prospect_guide",
  "compare_ad", "ads_lp", "tools", "content", "partner", "home", "not_intent", "app", "other",
] as const;

// Rules run on the path with any locale prefix (/en-gb, /es-419) removed. Paid landing pages
// (/ads/…) are their own classes: arriving from an ad is not the same as browsing there.
// clients/company.json site_paths sets the rule per class (its "ad" class = ads_lp; "" turns a class off);
// classes it leaves out use these generic defaults.
const DEFAULT_RULES: [string, string][] = [
  ["compare_ad", "^/ads/.*(comparison|compare|pricing|price|alternative|vs-)"],
  ["ads_lp", "^/ads/"],
  ["pricing", "^/pricing\\b"],
  ["demo", "^/(book-a-demo|demo|thankyou|thank-you)\\b"],
  ["compare", "^/(compare|vs|alternatives?)\\b|price-comparison|-alternative|-vs-"],
  ["signup", "^/(signup|sign-up|get-started)\\b"],
  ["product", "^/(product|platform|features|faq)"],
  ["integrations", "^/integrations?\\b"],
  ["solutions", "^/solutions\\b"],
  ["customers", "^/(customers|case-stud)"],
  ["tools", "calculator|checker|grader|quiz|template"],
  ["content", "^/(blog|guides?|resources|learn)"],
  ["partner", "^/partners?\\b"],
  ["not_intent", "^/(careers|terms|privacy|security|status|login|legal)\\b"],
];
const HOME_RULE = /^\/?$|^\/[a-z]{2}(-[a-z0-9]{2,3})?\/?$/; //   root or a locale root (/en-gb, /es-419)
const CONFIG_CLASS: Record<string, string> = { ad: "ads_lp" };

let rulesFor: CompanyConfig | null = null;
let rules: [RegExp, string][] = [];
function pageRules(): [RegExp, string][] {
  const c = company();
  if (rulesFor === c) return rules;
  const configured = Object.entries(c.site_paths ?? {})
    .map(([k, p]) => [CONFIG_CLASS[k] ?? k, p] as [string, string])
    .filter(([k]) => (PAGE_CLASSES as readonly string[]).includes(k));
  const seen = new Set(configured.map(([k]) => k));
  const all = [...configured, ...DEFAULT_RULES.filter(([k]) => !seen.has(k))].filter(([, p]) => !!p);
  rules = [...all.map(([k, p]) => [new RegExp(p, "i"), k] as [RegExp, string]), [HOME_RULE, "home"]];
  rulesFor = c;
  return rules;
}

// The app and the website can share one Factors project. The product's own hosts (app_hosts) are app
// usage, and app-style paths (app_paths) count as app usage on any of our hosts.

/** "app.example.com/onboarding?x" → surface, host+path (no query) and page class. */
export function classifyUrl(raw: string | null | undefined): { surface: Surface; path: string; pageClass: string } {
  const url = (raw ?? "").trim().toLowerCase().replace(/^[a-z]+:\/\//, "").split(/[?#]/)[0];
  const slash = url.indexOf("/");
  const host = (slash < 0 ? url : url.slice(0, slash)).replace(/:\d+$/, "");
  const path = (slash < 0 ? "/" : url.slice(slash)).replace(/\/+$/, "") || "/";
  let surface: Surface = hostSurface(host) ?? "other";
  const clean = `${host}${path === "/" ? "" : path}`;
  const bare = path.replace(/^\/[a-z]{2}(-[a-z0-9]{2,3})?(?=\/|$)/, "") || "/";
  if (surface === "web" && appPaths()?.test(bare)) surface = "app";
  // App pages are product usage (customers revisit /onboarding too), never website intent.
  if (surface === "app") return { surface, path: clean, pageClass: "app" };
  if (surface !== "web") return { surface, path: clean, pageClass: "other" };
  for (const [re, cls] of pageRules()) if (re.test(bare)) return { surface, path: clean, pageClass: cls };
  return { surface, path: clean, pageClass: "other" };
}

// ---- report ingest -----------------------------------------------------------------

type ReportGroup = { headers: string[]; rows: unknown[][] | null };

/** Accepts the raw MCP tool result ({result: "<json>"}) or the report JSON itself. */
export function parseReport(raw: string): { groups: ReportGroup[]; from: number | null; to: number | null } {
  let body = JSON.parse(raw) as Record<string, unknown>;
  if (typeof body.result === "string") body = JSON.parse(body.result) as Record<string, unknown>;
  const results = body.results as { result_group?: ReportGroup[] } | undefined;
  if (!results?.result_group?.length) throw new Error("not a Factors report: no result_group");
  return { groups: results.result_group, from: (body.from as number) ?? null, to: (body.to as number) ?? null };
}

/**
 * One ET day of the TAM Feed report → factors_report_rows (that day's rows are replaced).
 * Group 0 carries the real day; rows with aggregate 0 are Factors' per-day echoes and are dropped.
 * Falls back to group 1 (deduped, dateless) when group 0 is missing.
 */
export async function ingestReportDay(db: DB, day: string, raw: string, storageKey: string | null = null) {
  const { groups } = parseReport(raw);
  const g = groups.find((x) => x.headers.includes("datetime") && x.rows?.length) ?? groups.find((x) => x.rows?.length);
  if (!g) throw new Error(`report for ${day} has no rows`);
  const H = (name: string) => g.headers.indexOf(name);
  const iDom = H("$6Signal_domain");
  const iUrl = H("$initial_page_url");
  const iCh = g.headers.findIndex((h) => h === "$initial_channel" || h === "$channel");
  const iSec = H("$session_spent_time");
  const iAgg = H("aggregate");
  const iDt = H("datetime");
  if (iDom < 0 || iUrl < 0 || iAgg < 0) throw new Error(`report headers missing domain/url/aggregate: ${g.headers.join(", ")}`);
  if (g.rows!.length >= 20000) throw new Error(`report for ${day} hit Factors' 20,000-row cap — rows were dropped; pull a shorter window`);

  const agg = new Map<string, { domain: string; surface: Surface; landing_url: string; page_class: string; channel: string | null; sessions: number; seconds: number }>();
  for (const r of g.rows!) {
    if (Number(r[iAgg]) <= 0) continue;
    if (iDt >= 0 && String(r[iDt]).slice(0, 10) !== day) continue;
    const d = normalizeDomain(String(r[iDom] ?? ""));
    if (!d.ok) continue; // "$none" = unresolved visitor
    const { surface, path, pageClass } = classifyUrl(String(r[iUrl] ?? ""));
    const channel = iCh >= 0 && r[iCh] && r[iCh] !== "$none" ? String(r[iCh]) : null;
    const key = `${d.domain}|${path}|${channel}`;
    const row = agg.get(key) ?? { domain: d.domain, surface, landing_url: path, page_class: pageClass, channel, sessions: 0, seconds: 0 };
    row.sessions += 1;
    row.seconds += iSec >= 0 ? Number(r[iSec]) || 0 : 0;
    agg.set(key, row);
  }
  const rows = [...agg.values()];
  await db.transaction().execute(async (trx) => {
    await trx.deleteFrom("factors_report_rows").where("day", "=", day).execute();
    for (let i = 0; i < rows.length; i += 1000) {
      await trx.insertInto("factors_report_rows").values(rows.slice(i, i + 1000).map((x) => ({ ...x, day, seconds: Math.round(x.seconds * 100) / 100 }))).execute();
    }
    const domains = new Set(rows.map((x) => x.domain));
    const sessions = rows.reduce((s, x) => s + x.sessions, 0);
    await trx
      .insertInto("factors_report_days")
      .values({ day, rows: rows.length, sessions, domains: domains.size, storage_key: storageKey })
      .onConflict((oc) => oc.column("day").doUpdateSet({ rows: rows.length, sessions, domains: domains.size, storage_key: storageKey, ingested_at: new Date() }))
      .execute();
    // Discovery: every visiting domain gets a factors_domains row; in-TAM ones are linked.
    await sql`
      insert into factors_domains (domain, first_seen, last_seen)
      select domain, min(day), max(day) from factors_report_rows where day = ${day}::date and surface <> 'internal' group by domain
      on conflict (domain) do update set
        first_seen = least(factors_domains.first_seen, excluded.first_seen),
        last_seen = greatest(factors_domains.last_seen, excluded.last_seen),
        updated_at = now()`.execute(trx);
  });
  await linkAccounts(db);
  return { day, rows: rows.length, domains: new Set(rows.map((x) => x.domain)).size };
}

/** Links factors_domains to accounts by domain or alias; marks in-TAM domains as 'tam' for the gate. */
export async function linkAccounts(db: DB): Promise<void> {
  // A subdomain account that was rolled up (alias_of, subdomains.ts) links to its brand account, not itself.
  await sql`
    update factors_domains f set account_id = t.id,
      gate_status = case when t.tam_status = 'active' then 'tam' when t.tam_status = 'candidate' then 'candidate' else f.gate_status end
    from accounts a join accounts t on t.id = coalesce(a.alias_of, a.id)
    where (a.domain = f.domain or f.domain = any(a.aliases))
      and (f.account_id is distinct from t.id or (t.tam_status = 'active' and f.gate_status <> 'tam'))`.execute(db);
}

// ---- journey API -------------------------------------------------------------------

const factorsEnv = z.object({ FACTORS_API_KEY: z.string().min(16, "FACTORS_API_KEY is not set") });

type JourneyActivity = { event_id: string; event_name: string; event_type: number; display_name: string; properties: Record<string, unknown> | null; timestamp: number };
type JourneyUser = { user_id: string; is_anonymous: boolean; user_activities: JourneyActivity[] | null };

export type JourneyResult = { status: "ok"; users: JourneyUser[] } | { status: "none" } | { status: "throttled"; retryAfterSec: number } | { status: "error"; detail: string };

export async function fetchJourney(domain: string, from: Date, to: Date = new Date()): Promise<JourneyResult> {
  const { FACTORS_API_KEY } = envSlice(factorsEnv);
  // Only YYYY-MM-DD is accepted in practice (timestamps return 400 despite the docs); `to` covers that whole day.
  const fmt = (d: Date) => d.toISOString().slice(0, 10);
  const url = `https://api.factors.ai/open/v1/account/${encodeURIComponent(domain)}/journey?from=${fmt(from)}&to=${fmt(to)}`;
  let res: Response;
  try {
    res = await fetch(url, { headers: { authorization: `Bearer ${FACTORS_API_KEY}` }, signal: AbortSignal.timeout(60_000) });
  } catch (e) {
    return { status: "error", detail: (e as Error).message.slice(0, 200) };
  }
  if (res.status === 404) return { status: "none" };
  if (res.status === 429) return { status: "throttled", retryAfterSec: Number(res.headers.get("retry-after")) || 900 };
  if (!res.ok) return { status: "error", detail: `HTTP ${res.status}: ${(await res.text()).slice(0, 200)}` };
  const body = (await res.json()) as unknown;
  return { status: "ok", users: Array.isArray(body) ? (body as JourneyUser[]) : [] };
}

const hashVisitor = (id: string) => createHash("sha256").update(id).digest("hex").slice(0, 16);

/** Journey users → web_events rows (sessions, page views, form submits; everything else is ignored). */
export function journeyEvents(domain: string, users: JourneyUser[]) {
  const out: Insertable<Database["web_events"]>[] = [];
  for (const u of users) {
    const visitor = hashVisitor(u.user_id);
    for (const a of u.user_activities ?? []) {
      const p = a.properties ?? {};
      let kind: string | null = null;
      let url: unknown;
      if (a.event_name === "$session") { kind = "session"; url = p.$initial_page_url; }
      else if (a.display_name === "Page View") { kind = "pageview"; url = p.$page_url ?? a.event_name; }
      else if (a.display_name === "Form submitted") { kind = "form"; url = p.$page_url; }
      if (!kind || !a.event_id || !a.timestamp) continue;
      const { surface, path, pageClass } = classifyUrl(String(url ?? ""));
      const seconds = Number(kind === "session" ? p.$session_spent_time : p.$page_spent_time);
      out.push({
        event_id: a.event_id,
        domain,
        ts: new Date(a.timestamp * 1000),
        kind,
        surface,
        path,
        page_class: pageClass,
        channel: kind === "session" && p.$channel ? String(p.$channel) : null,
        seconds: Number.isFinite(seconds) ? String(Math.round(seconds * 100) / 100) : null,
        page_count: kind === "session" && Number.isFinite(Number(p.$page_count)) ? Number(p.$page_count) : null,
        visitor,
        known_visitor: !u.is_anonymous,
      });
    }
  }
  return out;
}

const HISTORY_START = new Date("2025-01-01T00:00:00Z"); // first-ever fetch reaches back this far (first visit)

/** Fetches new journey events for one domain and stores them. Incremental after the first fetch. */
export async function syncJourney(db: DB, domain: string): Promise<{ status: JourneyResult["status"]; detail?: string }> {
  const row = await db.selectFrom("factors_domains").select(["journey_through"]).where("domain", "=", domain).executeTakeFirst();
  const from = row?.journey_through ? new Date(new Date(row.journey_through as unknown as string).getTime() - 2 * 86400000) : HISTORY_START; // 2-day overlap; event ids dedupe
  const to = new Date();
  const r = await fetchJourney(domain, from, to);
  if (r.status === "throttled") return { status: r.status };
  if (r.status === "ok") {
    const events = journeyEvents(domain, r.users);
    for (let i = 0; i < events.length; i += 500) {
      await db.insertInto("web_events").values(events.slice(i, i + 500)).onConflict((oc) => oc.column("event_id").doNothing()).execute();
    }
  }
  const status = r.status === "ok" ? "ok" : r.status;
  await db
    .updateTable("factors_domains")
    .set({
      journey_status: status,
      journey_checked_at: to,
      // a 404 also means "nothing in this range" — keep the old high-water mark so history isn't skipped
      ...(r.status === "ok" ? { journey_through: to } : {}),
      updated_at: new Date(),
    })
    .where("domain", "=", domain)
    .execute();
  return { status, detail: r.status === "error" ? r.detail : undefined };
}

// ---- rollups -----------------------------------------------------------------------

/**
 * Recomputes activity rollups for the given domains from web_events.
 *   trend   new      first web visit within 14 days
 *           surging  2+ sessions in 7 days at twice the prior 23 days' rate
 *           steady   active in the last 30 days otherwise
 *           cooling  active 8–30 days ago, nothing in 7 days
 *           dark     3+ sessions 30–90 days ago, nothing in 30 days
 *   score   WEBSITE intent only: recency-decayed (half-life 5 days) sum over 30 days of active web
 *           days weighted by the strongest page class seen that day (PAGE_WEIGHT: pricing, demo,
 *           comparison, sign-up, comparison/pricing ads ×3, other ad pages ×2, product pages ×1.5,
 *           else ×1); multi-visitor accounts get +25%. App usage has its own fields.
 *   quality excluded = our own / competitor / ISP domain (some sit in the TAM sheet);
 *           scraper = 15+ sessions in 30 days with 70%+ under 3 seconds; internal = mostly dev/staging.
 */
export async function refreshRollups(db: DB, domains: string[]): Promise<number> {
  if (!domains.length) return 0;
  const high = sql.join(HIGH_INTENT.map((c) => sql`${c}`));
  const r = await sql`
    with d as (select unnest(${domains}::text[]) as domain),
    e as (select w.* from web_events w join d using (domain)),
    s as (
      select domain,
        min(ts) filter (where kind = 'session' and surface = 'web') as web_first,
        max(ts) filter (where kind = 'session' and surface = 'web') as web_last,
        count(*) filter (where kind = 'session' and surface = 'web' and ts > now() - interval '7 days')::int as s7,
        count(*) filter (where kind = 'session' and surface = 'web' and ts > now() - interval '30 days')::int as s30,
        count(*) filter (where kind = 'session' and surface = 'web' and ts > now() - interval '90 days')::int as s90,
        count(*) filter (where kind = 'session' and surface = 'web' and ts <= now() - interval '30 days' and ts > now() - interval '90 days')::int as s30_90,
        count(*) filter (where kind = 'session' and surface = 'web' and ts <= now() - interval '7 days' and ts > now() - interval '30 days')::int as s8_30,
        count(distinct date_trunc('day', ts at time zone 'America/New_York')) filter (where kind = 'session' and surface = 'web' and ts > now() - interval '30 days')::int as days30,
        coalesce(sum(seconds) filter (where kind = 'session' and surface = 'web' and ts > now() - interval '30 days'), 0) as sec30,
        min(ts) filter (where surface = 'app') as app_first,
        max(ts) filter (where surface = 'app') as app_last,
        count(*) filter (where kind = 'session' and surface = 'app' and ts > now() - interval '30 days')::int as app30,
        count(distinct visitor) filter (where ts > now() - interval '90 days' and surface = 'web')::int as vis90,
        count(distinct visitor) filter (where ts > now() - interval '90 days' and surface = 'web' and known_visitor)::int as known90,
        count(*) filter (where kind = 'form' and ts > now() - interval '90 days')::int as forms90,
        count(*) filter (where kind = 'session' and ts > now() - interval '30 days')::int as raw30,
        count(*) filter (where kind = 'session' and ts > now() - interval '30 days' and coalesce(seconds, 0) < 3)::int as bounce30,
        count(*) filter (where surface = 'internal')::int as internal_n,
        count(*) filter (where surface in ('web','app'))::int as real_n
      from e group by domain
    ),
    hi as (
      select distinct on (domain) domain, ts as hi_at, page_class as hi_class
      from e where page_class in (${high}) and surface = 'web' order by domain, ts desc
    ),
    pages as (
      select domain, jsonb_object_agg(page_class, n) as pages
      from (select domain, page_class, count(*)::int as n from e
            where surface = 'web' and kind in ('pageview','session') and ts > now() - interval '30 days' group by 1, 2) x
      group by domain
    ),
    top as (
      select distinct on (domain) domain, path as top_page
      from (select domain, path, count(*) as n from e where surface = 'web' and kind = 'pageview' and ts > now() - interval '30 days' group by 1, 2) x
      order by domain, n desc, path
    ),
    ch as (
      select domain,
        (array_agg(channel order by ts asc) filter (where channel is not null))[1] as first_ch,
        (array_agg(channel order by ts desc) filter (where channel is not null))[1] as last_ch
      from e where kind = 'session' and surface in ('web','app') group by domain
    ),
    weights as (select key as page_class, value::numeric as w from jsonb_each_text(${JSON.stringify(PAGE_WEIGHT)}::jsonb)),
    daily as (
      select e.domain, date_trunc('day', e.ts) as day, max(coalesce(weights.w, 1)) as w
      from e left join weights using (page_class)
      where e.ts > now() - interval '30 days' and e.surface = 'web' group by 1, 2
    ),
    score as (
      select domain, sum(power(0.5, extract(epoch from now() - day) / 86400 / 5.0) * w) as score
      from daily group by domain
    )
    update factors_domains f set
      web_first_visit = s.web_first,
      web_last_visit = s.web_last,
      web_sessions_7d = s.s7,
      web_sessions_30d = s.s30,
      web_sessions_90d = s.s90,
      web_active_days_30d = s.days30,
      web_seconds_30d = round(s.sec30::numeric, 1),
      app_first_seen = s.app_first,
      app_last_seen = s.app_last,
      app_sessions_30d = s.app30,
      last_high_intent_at = hi.hi_at,
      last_high_intent_class = hi.hi_class,
      pages_30d = coalesce(pages.pages, '{}'::jsonb),
      top_page_30d = top.top_page,
      first_channel = ch.first_ch,
      last_channel = ch.last_ch,
      visitors_90d = s.vis90,
      known_visitors_90d = s.known90,
      forms_90d = s.forms90,
      trend = case
        when s.web_first > now() - interval '14 days' then 'new'
        when s.s7 >= 2 and s.s7 * 23.0 / 7 >= 2 * greatest(s.s30 - s.s7, 1) then 'surging'
        when s.s7 > 0 then 'steady'
        when s.s8_30 > 0 then 'cooling'
        when s.s30_90 >= 3 then 'dark'
        else null end,
      intent_score = round(coalesce(score.score, 0)::numeric * (case when s.vis90 >= 2 then 1.25 else 1 end), 2),
      quality = case
        when f.domain = any(${[...blockedDomains()]}::text[]) then 'excluded'
        when s.raw30 >= 15 and s.bounce30 >= 0.7 * s.raw30 then 'scraper'
        when s.internal_n > s.real_n then 'internal'
        else 'ok' end,
      updated_at = now()
    from s
      left join hi using (domain) left join pages using (domain) left join top using (domain)
      left join ch using (domain) left join score using (domain)
    where f.domain = s.domain`.execute(db);
  return Number(r.numAffectedRows ?? 0);
}

/**
 * Keeps the TAM's "Website visit (12 mo)" signal dated: one observation per account per new
 * last-visit day, so the existing `website_visit=dated` filter works off real visit dates.
 */
export async function writeVisitSignals(db: DB, domains: string[]): Promise<number> {
  if (!domains.length) return 0;
  const rows = await sql<{ account_id: string; day: string }>`
    select f.account_id, to_char(f.web_last_visit at time zone 'America/New_York', 'YYYY-MM-DD') as day
    from factors_domains f
    where f.domain = any(${domains}::text[]) and f.account_id is not null and f.web_last_visit is not null and f.quality = 'ok'
      and not exists (select 1 from observations o where o.account_id = f.account_id and o.field_key = 'sig_website_visit'
                      and o.source_name = 'factors' and o.event_date = (f.web_last_visit at time zone 'America/New_York')::date)`.execute(db);
  if (!rows.rows.length) return 0;
  await db
    .insertInto("observations")
    .values(rows.rows.map((r) => ({
      account_id: r.account_id,
      field_key: "sig_website_visit",
      value: "true",
      source_kind: "provider",
      source_name: "factors",
      precedence: 50,
      observed_at: new Date(),
      event_date: r.day,
      date_basis: "event",
      expires_at: new Date(Date.parse(r.day) + 365 * 86400000),
      confidence: "confirmed",
      method: `Factors journey: website session on ${companySite().replace(/^https?:\/\/(www\.)?/, "")} (IP-resolved account)`,
    })))
    .execute();
  await refreshCurrent(db, rows.rows.map((r) => r.account_id));
  return rows.rows.length;
}

// ---- CRM touch state -----------------------------------------------------------------


/** Lifecycle, last contacted and open deals from HubSpot (warehouse) for the given domains. */
export async function refreshCrm(db: DB, graphed: Graphed, domains: string[]): Promise<number> {
  if (!domains.length || !graphed.isConfigured()) return 0;
  let n = 0;
  for (let i = 0; i < domains.length; i += 300) {
    const chunk = domains.slice(i, i + 300).filter((d) => /^[a-z0-9.-]+$/.test(d)); // normalized domains only, inlined below
    if (!chunk.length) continue;
    type Row = { dom: string | null; web: string | null; stage: string | null; last: string | null; open: number | null; modified: string | null };
    const { results } = await graphed.warehouse.query<Row>(
      `select lower(property_domain) as dom, property_website as web, property_lifecyclestage as stage,
         toString(property_notes_last_contacted) as last, property_hs_num_open_deals as open, toString(property_hs_lastmodifieddate) as modified
       from ${HUBSPOT_SCHEMA}.company
       where coalesce(_fivetran_deleted, false) = false and lower(property_domain) in (${chunk.map((d) => `'${d}'`).join(",")})`,
    );
    const best = new Map<string, Row>();
    for (const r of results) {
      const d = normalizeDomain(r.dom);
      if (!d.ok) continue;
      const cur = best.get(d.domain);
      // several company records per domain: the most recently contacted wins, then the most recently modified
      if (!cur || (r.last ?? "") > (cur.last ?? "") || ((r.last ?? "") === (cur.last ?? "") && (r.modified ?? "") > (cur.modified ?? ""))) best.set(d.domain, r);
    }
    for (const dom of chunk) {
      const r = best.get(dom);
      const last = r?.last && !r.last.startsWith("1970") ? new Date(r.last.replace(" ", "T") + (r.last.includes("Z") ? "" : "Z")) : null;
      await db
        .updateTable("factors_domains")
        .set({ crm_lifecycle: CRM_STAGE_LABEL.get(stageFromHubspot(r?.stage) ?? "") ?? null, crm_last_contacted: last && !Number.isNaN(last.getTime()) ? last : null, crm_open_deals: r?.open === null || r?.open === undefined ? null : Number(r.open), crm_checked_at: new Date() })
        .where("domain", "=", dom)
        .execute();
      n++;
    }
  }
  return n;
}

// ---- settings ------------------------------------------------------------------------

export async function factorsSetting<T>(db: DB, key: string, fallback: T): Promise<T> {
  const r = await db.selectFrom("app_settings").select("value").where("key", "=", key).executeTakeFirst();
  return (r?.value as T) ?? fallback;
}

export const factorsAccountUrl = (domain: string) =>
  `https://app.factors.ai/profiles/accounts/${Buffer.from("dom-" + Buffer.from("2-" + domain).toString("base64")).toString("base64")}?group=$domains&view=birdview`;

/** Re-applies classifyUrl to stored events and report rows (after the page rules / app paths change). */
export async function reclassifyStored(db: DB): Promise<{ events: number; reportRows: number }> {
  let events = 0;
  let reportRows = 0;
  for (const [table, col] of [["web_events", "path"], ["factors_report_rows", "landing_url"]] as const) {
    const rows = await sql<{ path: string; surface: string; page_class: string }>`
      select distinct ${sql.ref(col)} as path, surface, page_class from ${sql.table(table)} where surface in ('web', 'app')`.execute(db);
    for (const r of rows.rows) {
      const c = classifyUrl(r.path);
      if (c.surface === r.surface && c.pageClass === r.page_class) continue;
      const u = await sql`update ${sql.table(table)} set surface = ${c.surface}, page_class = ${c.pageClass}
        where ${sql.ref(col)} = ${r.path} and surface = ${r.surface} and page_class = ${r.page_class}`.execute(db);
      if (table === "web_events") events += Number(u.numAffectedRows ?? 0);
      else reportRows += Number(u.numAffectedRows ?? 0);
    }
  }
  return { events, reportRows };
}
