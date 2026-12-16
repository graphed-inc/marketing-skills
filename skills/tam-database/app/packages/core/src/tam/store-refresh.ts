import { sql, type Kysely } from "kysely";
import { z } from "zod";
import { envSlice } from "../config";
import type { Database } from "../db/types";
import type { ParsedObservation } from "./adapters";
import { writeObservations } from "./enrichment";
import { parseStore, type StoreRecord } from "./store-signals";

// All-store Store Leads refresh. store-signals.ts handles stores the feed discovered ("Store Leads new store",
// breakout reasons); this module keeps every OTHER ecommerce account fresh via the bulk endpoint (100 domains
// per call) and derives growth triggers for established stores (traffic jump, Plus upgrade, re-platform,
// trending). Store Leads is a flat subscription, so there is no per-call cost.

type DB = Kysely<Database>;
const env = z.object({ STORELEADS_TOKEN: z.string().min(10, "STORELEADS_TOKEN is not set") });
const DAY = 86400000;
const SOURCE = "storeleads_refresh";
const BULK_URL = "https://storeleads.app/json/api/v1/all/domain/bulk";
const BATCH = 100;

export const GROWTH = { minVisits: 5_000, visitGrowth: 0.3, plusDays: 90, weeklyDays: 7, monthlyDays: 30 } as const;

export interface GrowthInput {
  visits: number | null;
  /** Visits from our snapshot 25-60 days old (null when we have none yet). */
  prevVisits: number | null;
  /** Age of that snapshot in days (for the "in N wks" label). */
  prevDays?: number | null;
  plan: string | null;
  planChangedAt: string | null;
  platform: string | null;
  /** Platform on the most recent earlier snapshot. */
  prevPlatform: string | null;
  tags: string[];
}

const PLATFORM_NAMES: Record<string, string> = { woocommerce: "WooCommerce", bigcommerce: "BigCommerce", shopify: "Shopify", magento: "Magento", squarespace: "Squarespace", wix: "Wix", prestashop: "PrestaShop", opencart: "OpenCart", salesforce: "Salesforce Commerce", volusion: "Volusion", webflow: "Webflow", shopware: "Shopware" };
const prettyPlatform = (p: string) => PLATFORM_NAMES[p.trim().toLowerCase()] ?? p.trim().replace(/(^|[\s_-])(\w)/g, (_m, a, b) => a + b.toUpperCase());
const UNKNOWN_PLATFORM = new Set(["", "custom", "unknown"]);
const month = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });

/** Growth reasons for an ESTABLISHED store, strongest first. No revenue or follower reasons (those are new-store breakouts). */
export function growthReasons(s: GrowthInput, now: number = Date.now()): string[] {
  const out: string[] = [];
  if (s.visits !== null && s.prevVisits && s.visits >= GROWTH.minVisits) {
    const pct = s.visits / s.prevVisits - 1;
    if (pct >= GROWTH.visitGrowth) out.push(`Traffic +${Math.round(pct * 100)}% in ${Math.max(1, Math.round((s.prevDays ?? 42) / 7))} wks`);
  }
  if (/plus/i.test(s.plan ?? "") && s.planChangedAt) {
    const age = now - Date.parse(`${s.planChangedAt}T00:00:00Z`);
    if (age <= GROWTH.plusDays * DAY) out.push(`Moved to Shopify Plus ${month(s.planChangedAt)}`);
  }
  const cur = (s.platform ?? "").trim().toLowerCase();
  const prev = (s.prevPlatform ?? "").trim().toLowerCase();
  if (!UNKNOWN_PLATFORM.has(cur) && !UNKNOWN_PLATFORM.has(prev) && cur !== prev) out.push(`Moved to ${prettyPlatform(cur)} from ${prettyPlatform(prev)}`);
  const trending = s.tags.find((t) => /trending/i.test(t));
  if (trending) out.push(trending);
  return out;
}

type Fetched = { ok: true; records: Map<string, Record<string, unknown>> } | { ok: false };

export async function fetchBulk(domains: string[], auth: string): Promise<Fetched> {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const res = await fetch(BULK_URL, {
        method: "POST",
        headers: { authorization: auth, "content-type": "application/json", "user-agent": "tam-database/1.0" },
        body: JSON.stringify({ domains }),
        signal: AbortSignal.timeout(60_000),
      });
      if (res.status === 429) { await new Promise((r) => setTimeout(r, 3000 * (attempt + 1))); continue; }
      if (res.status >= 500) { await new Promise((r) => setTimeout(r, 2000 * (attempt + 1))); continue; }
      if (!res.ok) return { ok: false };
      const body = (await res.json()) as { domains?: Record<string, unknown>[] };
      const records = new Map<string, Record<string, unknown>>();
      for (const d of body.domains ?? []) {
        const key = typeof d.request_name === "string" ? d.request_name : typeof d.name === "string" ? d.name : null;
        if (key) records.set(key.toLowerCase(), d);
      }
      return { ok: true, records };
    } catch {
      await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
    }
  }
  return { ok: false };
}

export interface RefreshReport { selected: number; checked: number; found: number; notFound: number; errors: number; growth: number; revenueUpdated: number; ms: number }
export interface RefreshOpts { maxAccounts?: number; dryRun?: boolean; concurrency?: number; log?: (m: string) => void }

interface DueRow { id: string; domain: string; revenue_annual_usd: string | null; store_created_date: Date | null }

async function selectDue(db: DB, max: number): Promise<DueRow[]> {
  const rows = await sql<DueRow & { weekly: boolean }>`
    select id, domain, revenue_annual_usd, store_created_date, weekly from (
      select id, domain, revenue_annual_usd, store_created_date, store_checked_at,
        (revenue_sort between 5e6 and 75e6 or coalesce(why_now_intent, 0) >= 1) as weekly
      from accounts
      where tam_status = 'active' and tam_segment = 'ecommerce' and hosted_store = false
        and tam_source is distinct from 'Store Leads new store'
    ) a
    where store_checked_at is null
       or store_checked_at < now() - (case when weekly then interval '${sql.raw(String(GROWTH.weeklyDays))} days' else interval '${sql.raw(String(GROWTH.monthlyDays))} days' end)
    order by weekly desc, store_checked_at nulls first, store_checked_at asc
    limit ${max}`.execute(db);
  return rows.rows;
}

const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);

interface Prev { oldVisits: Map<string, { visits: number; day: string }>; lastPlatform: Map<string, string | null> }

async function loadPrev(db: DB, ids: string[], now: number): Promise<Prev> {
  const oldRows = await sql<{ account_id: string; visits: number | null; day: string }>`
    select distinct on (account_id) account_id, visits, day::text as day from store_snapshots
    where account_id = any(${ids}::bigint[]) and day between ${isoDay(now - 60 * DAY)}::date and ${isoDay(now - 25 * DAY)}::date and visits is not null
    order by account_id, day asc`.execute(db);
  // The oldest snapshot in the last 90 days (not the latest), so a re-platform stays flagged for ~90 days whatever the
  // cohort's cadence; with only today's row there is nothing to compare yet.
  const lastRows = await sql<{ account_id: string; platform: string | null }>`
    select distinct on (account_id) account_id, platform from store_snapshots
    where account_id = any(${ids}::bigint[]) and day < ${isoDay(now)}::date and day >= ${isoDay(now - 90 * DAY)}::date and platform is not null
    order by account_id, day asc`.execute(db);
  return {
    oldVisits: new Map(oldRows.rows.map((r) => [String(r.account_id), { visits: Number(r.visits), day: r.day }])),
    lastPlatform: new Map(lastRows.rows.map((r) => [String(r.account_id), r.platform])),
  };
}

export async function refreshAllStores(db: DB, opts: RefreshOpts = {}): Promise<RefreshReport> {
  const t0 = Date.now();
  const log = opts.log ?? (() => {});
  const token = envSlice(env).STORELEADS_TOKEN;
  const auth = token.startsWith("Bearer ") ? token : `Bearer ${token}`;
  const rows = await selectDue(db, opts.maxAccounts ?? 20000);
  const out: RefreshReport = { selected: rows.length, checked: 0, found: 0, notFound: 0, errors: 0, growth: 0, revenueUpdated: 0, ms: 0 };
  const batches: DueRow[][] = [];
  for (let i = 0; i < rows.length; i += BATCH) batches.push(rows.slice(i, i + BATCH));
  const todo = opts.dryRun ? batches.slice(0, 1) : batches;
  let next = 0;

  const processBatch = async (batch: DueRow[]) => {
    const now = Date.now();
    const fetched = await fetchBulk(batch.map((b) => b.domain.toLowerCase()), auth);
    if (!fetched.ok) { out.errors += batch.length; return; }
    const found = batch.filter((b) => fetched.records.has(b.domain.toLowerCase()));
    const missing = batch.filter((b) => !fetched.records.has(b.domain.toLowerCase()));
    const prev = await loadPrev(db, found.map((f) => f.id), now);
    const today = isoDay(now);

    const updates: Record<string, unknown>[] = [];
    const snaps: { account_id: string; day: string; visits: number | null; sales_usd: number | null; platform: string | null; plan: string | null }[] = [];
    const revenueObs: { id: string; obs: ParsedObservation[] }[] = [];
    const samples: string[] = [];

    for (const a of found) {
      const raw = fetched.records.get(a.domain.toLowerCase())!;
      const s: StoreRecord = parseStore(raw);
      const platform = typeof raw.platform === "string" && raw.platform ? raw.platform.toLowerCase() : null;
      const old = prev.oldVisits.get(String(a.id));
      const prevDays = old ? (now - Date.parse(`${old.day}T00:00:00Z`)) / DAY : null;
      // Only the CURRENT plan counts for a Plus upgrade: a record with plan null and last_plan "Shopify Plus" (10 of 100 in
      // the first sample) reads like a store that left Plus, not one that just joined it.
      const currentPlan = typeof raw.plan === "string" && raw.plan ? raw.plan : null;
      const reasons = growthReasons({ visits: s.visits, prevVisits: old?.visits ?? null, prevDays, plan: currentPlan, planChangedAt: s.planChangedAt, platform, prevPlatform: prev.lastPlatform.get(String(a.id)) ?? null, tags: s.tags }, now);
      const growthFrac = old?.visits && s.visits ? s.visits / old.visits - 1 : null;
      snaps.push({ account_id: a.id, day: today, visits: s.visits, sales_usd: s.annualUsd, platform, plan: s.plan });
      updates.push({
        id: a.id, plan: s.plan, plan_changed_at: s.planChangedAt, tags: s.tags.length ? s.tags : null, visits: s.visits,
        growth_frac: growthFrac !== null ? growthFrac.toFixed(4) : null, followers: s.followersMax, state: s.state, growth: reasons.length ? reasons : null,
      });
      const obs: ParsedObservation[] = [];
      const cur = a.revenue_annual_usd === null ? null : Number(a.revenue_annual_usd);
      if (s.annualUsd !== null && (cur === null || !(cur > 0) || Math.abs(s.annualUsd - cur) / cur >= 0.05))
        obs.push({ field: "revenue_annual_usd", value: s.annualUsd, confidence: "estimate", method: "Store Leads estimated_sales ×12 (all-store refresh)" });
      if (s.createdAt && !a.store_created_date)
        obs.push({ field: "store_created_date", value: s.createdAt, confidence: "estimate", method: "Store Leads created_at (first seen on the platform)", eventDate: s.createdAt });
      if (obs.length) revenueObs.push({ id: a.id, obs });
      if (reasons.length) out.growth++;
      if (samples.length < 8 && (reasons.length || obs.length)) samples.push(`${a.domain}: ${reasons.join("; ") || "-"} | ${obs.map((o) => `${o.field}=${o.value}`).join(", ")}`);
    }
    out.found += found.length;
    out.notFound += missing.length;
    out.checked += batch.length;

    if (opts.dryRun) {
      log(`dry run: batch of ${batch.length} -> ${found.length} found, ${missing.length} not in Store Leads, ${out.growth} with growth reasons, ${revenueObs.filter((r) => r.obs.some((o) => o.field === "revenue_annual_usd")).length} revenue changes`);
      for (const m of samples) log(`  ${m}`);
      return;
    }

    if (snaps.length) {
      await db.insertInto("store_snapshots").values(snaps as never)
        .onConflict((oc) => oc.columns(["account_id", "day"]).doUpdateSet((eb) => ({ visits: eb.ref("excluded.visits"), sales_usd: eb.ref("excluded.sales_usd"), platform: eb.ref("excluded.platform"), plan: eb.ref("excluded.plan") }) as never))
        .execute();
    }
    if (updates.length) {
      await sql`
        update accounts a set
          store_plan = v.plan,
          store_plan_changed_at = v.plan_changed_at::timestamptz,
          store_tags = case when v.tags is null then null else array(select jsonb_array_elements_text(v.tags)) end,
          store_visits = v.visits,
          store_visits_growth = v.growth_frac::numeric,
          social_followers_max = v.followers,
          store_state = v.state,
          store_growth = case when v.growth is null then null else array(select jsonb_array_elements_text(v.growth)) end,
          store_growth_at = case
            when v.growth is null then null
            when a.store_growth is not distinct from array(select jsonb_array_elements_text(v.growth)) and a.store_growth_at is not null then a.store_growth_at
            else now() end,
          store_checked_at = now()
        from jsonb_to_recordset(${JSON.stringify(updates)}::jsonb) as v(id bigint, plan text, plan_changed_at text, tags jsonb, visits int, growth_frac text, followers int, state text, growth jsonb)
        where a.id = v.id`.execute(db);
    }
    if (missing.length) {
      await sql`update accounts set store_state = 'not_in_storeleads', store_checked_at = now() where id = any(${missing.map((m) => m.id)}::bigint[])`.execute(db);
    }
    for (const r of revenueObs) {
      try {
        await writeObservations(db, null, r.id, SOURCE, { observations: r.obs });
        if (r.obs.some((o) => o.field === "revenue_annual_usd")) out.revenueUpdated++;
      } catch (e) {
        log(`revenue write failed for account ${r.id}: ${(e as Error).message}`);
      }
    }
    log(`store refresh: ${out.checked}/${rows.length} checked, ${out.found} found, ${out.growth} growth, ${out.revenueUpdated} revenue updates, ${out.errors} errors`);
  };

  const worker = async () => {
    while (next < todo.length) {
      const batch = todo[next++];
      try { await processBatch(batch); } catch (e) { out.errors += batch.length; log(`batch failed: ${(e as Error).message}`); }
    }
  };
  await Promise.all(Array.from({ length: opts.concurrency ?? 3 }, worker));

  out.ms = Date.now() - t0;
  log(`store refresh${opts.dryRun ? " (dry run)" : ""}: ${JSON.stringify(out)}`);
  if (!opts.dryRun) {
    const v = JSON.stringify({ at: new Date().toISOString(), ...out });
    await db.insertInto("app_settings").values({ key: "store_refresh_last_run", value: v }).onConflict((oc) => oc.column("key").doUpdateSet({ value: v, updated_at: new Date() })).execute();
  }
  return out;
}
