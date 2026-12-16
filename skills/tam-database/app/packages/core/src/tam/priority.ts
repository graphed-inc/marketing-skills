import { sql, type Kysely } from "kysely";
import type { Database } from "../db/types";
import type { Filters } from "./query";
import { WHY_NOW_FACTORS_JOIN, WHY_NOW_INTENT_LIVE, WHY_NOW_KEYS_LIVE, WHY_NOW_SCORE_LIVE, where } from "./query";
import { WHY_NOW_WEIGHTS } from "./why-now";

type DB = Kysely<Database>;

export const WHY_NOW_SETTING = "why_now_last_run";

/**
 * Writes each active account's why-now score, intent points and reason keys (migration 0017). Runs at the end of
 * crm-daily, factors-daily and prospects-daily, because each one changes inputs, and the 14/30-day windows move every day.
 * Only rows whose result changed are written. Accounts that left the TAM are cleared.
 */
export async function refreshWhyNow(db: DB, opts: { log?: (m: string) => void; onlyIntegrationGaps?: boolean } = {}) {
  const t0 = Date.now();
  // Scoped re-score after the shipped-integration registry changes (integration-gaps.ts writeShipped): only accounts that
  // asked for an integration can move, so the rank changes at once without a full pass.
  const scope = opts.onlyIntegrationGaps ? sql`and cardinality(accounts.integration_gaps) > 0` : sql``;
  const changed = await sql`
    update accounts a set why_now_score = s.score, why_now_intent = s.intent, why_now_keys = s.keys, why_now_at = now()
    from (
      select accounts.id, ${WHY_NOW_SCORE_LIVE}::smallint as score, ${WHY_NOW_INTENT_LIVE}::smallint as intent, ${WHY_NOW_KEYS_LIVE} as keys
      from accounts ${WHY_NOW_FACTORS_JOIN}
      where accounts.tam_status = 'active' ${scope}
    ) s
    where a.id = s.id and (a.why_now_score, a.why_now_intent, a.why_now_keys) is distinct from (s.score, s.intent, s.keys)`.execute(db);
  const cleared = await sql`
    update accounts set why_now_score = null, why_now_intent = null, why_now_keys = null, why_now_at = now()
    where tam_status <> 'active' and why_now_score is not null`.execute(db);
  const report = { at: new Date().toISOString(), changed: Number(changed.numAffectedRows ?? 0), cleared: Number(cleared.numAffectedRows ?? 0), ms: Date.now() - t0 };
  if (opts.onlyIntegrationGaps) return report;
  const value = JSON.stringify(report);
  await db.insertInto("app_settings").values({ key: WHY_NOW_SETTING, value }).onConflict((oc) => oc.column("key").doUpdateSet({ value, updated_at: new Date() })).execute();
  opts.log?.(`why-now refreshed: ${report.changed} changed, ${report.cleared} cleared, ${report.ms} ms`);
  return report;
}

// ---- /top: the highest-intent accounts nobody is working --------------------------------------------------------------
// "Unclaimed" = no AE owns the HubSpot company (owner=not_ae: no owner, an inactive owner, or a non-AE bulk owner),
// and nobody has logged a touch in 30 days (the daily top-10 rule). Customers, open deals, churned, disqualified and
// competitors are hidden by the default HubSpot exclusions. Companies over $500M or 10,000 employees are left out, as in
// the daily top 10.
// An account qualifies on TOP_MIN_INTENT intent points: one strong reason (a 3-point signal such as a pricing-page view,
// a renewal due, a new hire in a buyer title) or a stack of weaker ones. Background facts (competitor seen in a scan, store age, new
// store, headcount growth, sells internationally) never qualify an account on their own, but they still break ties.
export const TOP_MIN_INTENT = 3;
export const TOP_REVENUE_MAX = 500_000_000;
// Store Leads' estimate is ONLINE sales, so big industrial and services companies can show as $100M+ stores; headcount
// catches them.
export const TOP_EMPLOYEES_MAX = 10_000;
// Very large e-commerce brands rarely buy from a founder-led motion; tune this to where your customers actually are.
export const TOP_ECOM_REVENUE_MAX = 200_000_000;
export const TOP_CONTACT_COOLDOWN_DAYS = 30;

export function topFilters(opts: { segment?: "ecommerce" | "saas"; reason?: string[]; includeContacted?: boolean } = {}): Filters {
  return {
    intent_min: TOP_MIN_INTENT,
    owner: "not_ae",
    revenue_max: TOP_REVENUE_MAX,
    employees_max: TOP_EMPLOYEES_MAX,
    ecom_revenue_max: TOP_ECOM_REVENUE_MAX,
    flag_hide: ["bad_fit", "not_now"], // a teammate's "not now" takes it off /top for NOT_NOW_DAYS (flags.ts)
    ...(opts.includeContacted ? {} : { not_contacted_days: TOP_CONTACT_COOLDOWN_DAYS }),
    ...(opts.segment ? { segment: opts.segment } : {}),
    ...(opts.reason?.length ? { reason: opts.reason as Filters["reason"] } : {}),
    sort: "top",
  };
}

/** The reasons offered as filter chips on /top, strongest first (labels are short; the row badges carry the detail). */
export const TOP_REASONS: { key: keyof typeof WHY_NOW_WEIGHTS; label: string }[] = [
  { key: "signup", label: "Signed up free" },
  { key: "high_intent", label: "Viewed pricing, demo or comparison" },
  { key: "visit14", label: "On our site, last 14 days" },
  { key: "renewal", label: "Competitor renewal due" },
  { key: "money_hire", label: "New hire in a buyer title" },
  { key: "champion", label: "Ex-customer champion" },
  { key: "integration_shipped", label: "Integration they asked for shipped" },
  { key: "app", label: "Used our app" },
  { key: "new_leader", label: "New leader (imported flag)" },
  { key: "raised", label: "Raised money" },
  { key: "breakout", label: "Breakout store" },
  { key: "store_growth", label: "Store growing fast" },
  { key: "audience", label: "Big audience, small sales estimate" },
  { key: "surging", label: "Visits surging" },
  { key: "visit30", label: "On our site, 15–30 days ago" },
  { key: "lost", label: "Lost deal, win-back" },
  { key: "evaluated", label: "Compared us on a call" },
  { key: "new_store", label: "New store" },
];

/** How many accounts on /top (before the reason filter) carry each reason. The qualifying set is a few thousand rows. */
export async function topReasonCounts(db: DB, base: Filters): Promise<Record<string, number>> {
  const rows = await db.selectFrom("accounts").select("why_now_keys").where(where({ ...base, reason: undefined, sort: undefined })).execute();
  const counts: Record<string, number> = {};
  for (const r of rows) for (const k of r.why_now_keys ?? []) counts[k] = (counts[k] ?? 0) + 1;
  return counts;
}

/** When the stored scores were last refreshed (null before the first run). */
export async function whyNowLastRun(db: DB): Promise<{ at: string; changed: number } | null> {
  const r = await db.selectFrom("app_settings").select("value").where("key", "=", WHY_NOW_SETTING).executeTakeFirst().catch(() => undefined);
  if (!r) return null;
  const v = typeof r.value === "string" ? JSON.parse(r.value) : r.value;
  return v && typeof v === "object" && "at" in v ? (v as { at: string; changed: number }) : null;
}

export interface TopContact { account_id: string; full_name: string | null; title: string | null; work_email: string | null; email_status: string | null; linkedin_url: string | null; employment_start: Date | null; more: number }

/**
 * The one person to reach first at each account, for the /top rows: anyone who started in the last 120 days, then whoever
 * signed up for our product, then people in a buyer title (clients/company.json buyer_titles); at companies under $10M the
 * founder comes next (founders usually buy at that size), then founders elsewhere, then everyone else. A verified address
 * beats catch-all beats unchecked; invalid/disposable last.
 */
export async function bestContacts(db: DB, accountIds: string[]): Promise<Map<string, TopContact>> {
  const out = new Map<string, TopContact>();
  if (!accountIds.length) return out;
  const rows = await sql<TopContact>`
    select account_id, full_name, title, work_email, email_status, linkedin_url, employment_start, (n - 1)::int as more from (
      select c.*, count(*) over (partition by c.account_id) as n, row_number() over (partition by c.account_id order by
        (c.employment_start > current_date - 120) is true desc,
        case c.role_bucket when 'signup' then 0 when 'buyer' then 1
          when 'founder' then case when a.revenue_annual_usd < 10000000 then 2 else 4 end
          else 5 end,
        case when c.work_email is null then 4 when c.email_status = 'valid' then 0 when c.email_status = 'catch_all' then 1
             when c.email_status in ('invalid', 'disposable') then 3 else 2 end,
        c.updated_at desc) as rn
      from contacts c join accounts a on a.id = c.account_id where c.account_id = any(${accountIds}::bigint[])
    ) x where rn = 1`.execute(db);
  for (const r of rows.rows) out.set(String(r.account_id), r);
  return out;
}
