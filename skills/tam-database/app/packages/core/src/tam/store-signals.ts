import { sql, type Kysely } from "kysely";
import { z } from "zod";
import { envSlice } from "../config";
import type { Database } from "../db/types";
import type { ParsedObservation } from "./adapters";
import { writeObservations } from "./enrichment";

// Growth signals for newly discovered stores (optional, needs a Store Leads token): new e-commerce stores likely
// to have $3M+ in sales or fast, viral growth, so a rep can reach out first.
//
// Store Leads has no sales history on our plan (historical snapshots return 401), so "growth" comes from what a
// record does show, plus our own weekly snapshot of estimated visits:
//   $3M+ est. sales                   estimated_sales × 12
//   fast first year                   ≥ $1.5M within 12 months of Store Leads first seeing the store
//   moved to Shopify Plus             last_plan = Shopify Plus, changed in the last 12 months (they outgrew Basic)
//   Trending on TikTok                Store Leads tag
//   big following                     ≥ 50K followers on any network (Store Leads counts + our Instagram count)
//   traffic growth                    ≥ +30% visits vs our snapshot 25–60 days earlier (fills in from week 4)
// Store Leads is a subscription (no per-call charge). Runs in prospects-daily for stores the feed added.

type DB = Kysely<Database>;
const env = z.object({ STORELEADS_TOKEN: z.string().min(10, "STORELEADS_TOKEN is not set") });
const FIELDS = "merchant_name,platform,estimated_sales,estimated_visits,created_at,last_plan,plan,last_plan_change_at,tags,contact_info,state";
export const SNAPSHOT_FIELD = "store_visits_snapshot";
const SOURCE = "storeleads_refresh";
const DAY = 86400000;

export const BREAKOUT = { revenue: 3_000_000, firstYearRevenue: 1_500_000, followers: 50_000, visitGrowth: 0.3 } as const;

export interface StoreRecord {
  annualUsd: number | null;
  visits: number | null;
  createdAt: string | null;
  plan: string | null;
  planChangedAt: string | null;
  tags: string[];
  followersMax: number | null;
  state: string | null;
}

export function parseStore(d: Record<string, unknown>): StoreRecord {
  const sales = Number(d.estimated_sales);
  const visits = Number(d.estimated_visits);
  const followers = ((d.contact_info as { followers?: number }[] | undefined) ?? []).map((c) => (typeof c.followers === "number" ? c.followers : 0));
  return {
    annualUsd: Number.isFinite(sales) && sales > 0 ? Math.round((sales * 12) / 100) : null,
    visits: Number.isFinite(visits) && visits > 0 ? Math.round(visits) : null,
    createdAt: typeof d.created_at === "string" ? d.created_at.slice(0, 10) : null,
    plan: ((d.last_plan as string) || (d.plan as string)) ?? null,
    planChangedAt: typeof d.last_plan_change_at === "string" ? d.last_plan_change_at.slice(0, 10) : null,
    tags: Array.isArray(d.tags) ? (d.tags as string[]) : [],
    followersMax: followers.length ? Math.max(...followers) || null : null,
    state: (d.state as string) || null,
  };
}

const money = (n: number) => (n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : `$${Math.round(n / 1e3)}K`);
const kfmt = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : `${Math.round(n / 1e3)}K`);
const month = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });

/** The breakout reasons for one store, strongest first. Empty = not breaking out. */
export function breakoutReasons(s: StoreRecord & { instagram?: number | null; growth?: { pct: number; days: number } | null }, now = Date.now()): string[] {
  const out: string[] = [];
  const ageDays = s.createdAt ? (now - Date.parse(`${s.createdAt}T00:00:00Z`)) / DAY : null;
  if (s.annualUsd !== null && ageDays !== null && ageDays <= 365 && s.annualUsd >= BREAKOUT.firstYearRevenue) out.push(`${money(s.annualUsd)} in its first year`);
  else if (s.annualUsd !== null && s.annualUsd >= BREAKOUT.revenue) out.push(`${money(s.annualUsd)} est. sales`);
  if (s.growth && s.growth.pct >= BREAKOUT.visitGrowth) out.push(`Traffic +${Math.round(s.growth.pct * 100)}% in ${Math.round(s.growth.days / 7)} wks`);
  if (/plus/i.test(s.plan ?? "") && s.planChangedAt && now - Date.parse(`${s.planChangedAt}T00:00:00Z`) <= 365 * DAY) out.push(`Moved to Shopify Plus ${month(s.planChangedAt)}`);
  if (s.tags.some((t) => /trending/i.test(t))) out.push(s.tags.find((t) => /trending/i.test(t))!);
  const followers = Math.max(s.followersMax ?? 0, s.instagram ?? 0);
  if (followers >= BREAKOUT.followers) out.push(`${kfmt(followers)} followers`);
  return out;
}

async function fetchStore(domain: string, auth: string): Promise<Record<string, unknown> | null | "error"> {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch(`https://storeleads.app/json/api/v1/all/domain/${encodeURIComponent(domain)}?fields=${FIELDS}`, { headers: { authorization: auth, "user-agent": "tam-database/1.0" }, signal: AbortSignal.timeout(30_000) });
      if (res.status === 404) return null;
      if (res.status === 429) { await new Promise((r) => setTimeout(r, 3000 * (attempt + 1))); continue; }
      if (!res.ok) return "error";
      return ((await res.json()) as { domain?: Record<string, unknown> }).domain ?? null;
    } catch {
      await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
    }
  }
  return "error";
}

/**
 * Refreshes growth signals for stores the Store Leads feed added (and any ecom account added in the last
 * `addedWithinDays`), oldest check first. Weekly per store; safe to rerun.
 */
export async function refreshStoreSignals(db: DB, opts: { max?: number; staleDays?: number; concurrency?: number; log?: (m: string) => void } = {}): Promise<{ checked: number; breakout: number; notFound: number; errors: number }> {
  const log = opts.log ?? (() => {});
  const token = envSlice(env).STORELEADS_TOKEN;
  const auth = token.startsWith("Bearer ") ? token : `Bearer ${token}`;
  const rows = await db.selectFrom("accounts")
    .select(["id", "domain", "instagram_followers", "revenue_annual_usd", "store_created_date"])
    .where("tam_status", "=", "active")
    .where("tam_source", "=", "Store Leads new store")
    .where((eb) => eb.or([eb("store_checked_at", "is", null), eb("store_checked_at", "<", new Date(Date.now() - (opts.staleDays ?? 6) * DAY))]))
    .orderBy(sql`store_checked_at nulls first`).orderBy("created_at", "desc")
    .limit(opts.max ?? 3000)
    .execute();
  const out = { checked: 0, breakout: 0, notFound: 0, errors: 0 };
  let next = 0;
  const worker = async () => {
    while (next < rows.length) {
      const a = rows[next++];
      const d = await fetchStore(a.domain, auth);
      if (d === "error") { out.errors++; continue; }
      if (d === null) { out.notFound++; await db.updateTable("accounts").set({ store_checked_at: new Date() }).where("id", "=", a.id).execute(); continue; }
      const s = parseStore(d);
      // Growth vs our own earlier snapshot (25–60 days old, the oldest in that window).
      const prev = await db.selectFrom("observations").select(["value", "event_date"]).where("account_id", "=", a.id).where("field_key", "=", SNAPSHOT_FIELD)
        .where("event_date", ">=", new Date(Date.now() - 60 * DAY).toISOString().slice(0, 10) as never).where("event_date", "<=", new Date(Date.now() - 25 * DAY).toISOString().slice(0, 10) as never)
        .orderBy("event_date", "asc").limit(1).executeTakeFirst();
      const prevVisits = prev ? Number(prev.value) : null;
      const growth = prevVisits && s.visits ? { pct: s.visits / prevVisits - 1, days: (Date.now() - new Date(prev!.event_date!).getTime()) / DAY } : null;
      const reasons = breakoutReasons({ ...s, instagram: a.instagram_followers ? Number(a.instagram_followers) : null, growth });
      const today = new Date().toISOString().slice(0, 10);
      if (s.visits) {
        await db.insertInto("observations").values({
          account_id: a.id, field_key: SNAPSHOT_FIELD, value: JSON.stringify(s.visits), source_kind: "provider", source_name: SOURCE, precedence: 50,
          observed_at: new Date(), event_date: today, date_basis: "event", confidence: "estimate", method: "Store Leads estimated_visits (monthly), weekly snapshot for growth",
        }).execute();
      }
      await db.updateTable("accounts").set({
        store_plan: s.plan, store_plan_changed_at: s.planChangedAt ? new Date(s.planChangedAt) : null, store_tags: s.tags.length ? s.tags : null,
        store_visits: s.visits, store_visits_growth: growth ? growth.pct.toFixed(4) : null, social_followers_max: s.followersMax,
        store_breakout: reasons.length ? reasons : null, store_checked_at: new Date(),
      }).where("id", "=", a.id).execute();
      // Revenue and first-seen date are typed columns built from observations; write them only when they change.
      const obs: ParsedObservation[] = [];
      if (s.annualUsd !== null && Number(a.revenue_annual_usd ?? -1) !== s.annualUsd) obs.push({ field: "revenue_annual_usd", value: s.annualUsd, confidence: "estimate", method: "Store Leads estimated_sales ×12 (weekly refresh of new stores)" });
      const created = a.store_created_date ? new Date(a.store_created_date).toISOString().slice(0, 10) : null;
      if (s.createdAt && created !== s.createdAt) obs.push({ field: "store_created_date", value: s.createdAt, confidence: "estimate", method: "Store Leads created_at (first seen on the platform)", eventDate: s.createdAt });
      if (obs.length) await writeObservations(db, null, a.id, SOURCE, { observations: obs });
      out.checked++;
      if (reasons.length) out.breakout++;
      if (out.checked % 200 === 0) log(`store signals: ${out.checked}/${rows.length}, ${out.breakout} breaking out`);
    }
  };
  await Promise.all(Array.from({ length: opts.concurrency ?? 4 }, worker));
  log(`store signals: ${out.checked} checked, ${out.breakout} breaking out, ${out.notFound} no longer in Store Leads, ${out.errors} errors`);
  return out;
}
