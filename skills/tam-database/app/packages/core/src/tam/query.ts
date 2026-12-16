import { sql, type Expression, type ExpressionBuilder, type Kysely, type SqlBool } from "kysely";
import { z } from "zod";
import type { Database } from "../db/types";
import { LOST_REASONS, PAIN_TAGS, WINBACK_REASONS } from "./call-taxonomy";
import { LOST_TO_VALUES } from "./crm-deals";
import { CRM_STAGE_SLUGS, DEFAULT_CRM_EXCLUDE } from "./crm-lifecycle";
import { PAGE_CLASSES } from "./factors";
import { bestFitBands, toolNames } from "./company";
import { COMPETITORS, FIELD_BY_KEY } from "./fields";
import { SHIPPED_SETTING, SLUG_PATTERN, parseShipped, type ShippedIntegration } from "./integrations";
import { NOT_NOW_DAYS, REP_FLAGS } from "./flags";
import { AUDIENCE_TAG, MONEY_HIRE_DAYS, SIGNUP_DAYS, RENEWAL_WINDOW_DAYS, WHY_NOW_WEIGHTS as W } from "./why-now";

type WhyNowKey = keyof typeof W;

// Allowlisted account filters shared by the UI, the read API and exports.
// Everything is parameterized; there is no free-form SQL anywhere on the team side.

const bool = z.enum(["true", "false"]).transform((v) => v === "true");
const csv = z.string().transform((s) => s.split(",").map((x) => x.trim()).filter(Boolean));
const num = z.coerce.number().finite();

export const SIGNAL_MODES = ["reported", "dated", "any"] as const; // any = reported or dated

// HubSpot lifecycle values a filter can name; not_in_hubspot = no company record with a stage.
/** Text for a LIKE pattern, matched literally: \\ % and _ are escaped (backslash is Postgres' default LIKE escape). */
export const escLike = (v: string) => v.replace(/[\\%_]/g, (ch) => `\\${ch}`);

export const CRM_FILTER_VALUES = [...CRM_STAGE_SLUGS, "not_in_hubspot"] as const;

export const FilterSchema = z
  .object({
    q: z.string().trim().max(100), //                   domain prefix or name contains
    segment: z.enum(["ecommerce", "saas"]),
    subsegment: csv, //                                  ecom_subsegment in (…)
    industry: z.string().trim().max(200), //            industry path prefix, case-insensitive
    platform: csv,
    country: csv,
    state: csv,
    revenue_min: num, //                                 annual USD
    revenue_max: num,
    revenue_range: csv, //                               band in (…) — SaaS rows have a band but no USD estimate
    store_age_max_years: num, //                         computed from store_created_date
    store_age_min_years: num,
    store_lt_3y_reported: bool, //                       the sheet's own flag
    new_leader: z.enum(SIGNAL_MODES), //                 reported = unexpired source flag; dated = event in last 90d
    website_visit: z.enum(SIGNAL_MODES), //              reported = unexpired flag; dated = visit event in last 365d
    competitor: csv.pipe(z.array(z.string().refine((v) => COMPETITORS.includes(v), "unknown competitor"))), // any of (clients/company.json keys), status confirmed/likely
    has_currency_selector: bool,
    has_pricing_page: bool,
    has_demo_cta: bool,
    has_signup_cta: bool,
    hit_any_signal: bool,
    intl: z.enum(["currency"]), //                       sells internationally: the site has a currency selector
    saas_motion: z.enum(["demo", "signup", "pricing"]), // demo CTA (sales-led), sign-up CTA (self-serve), public pricing page
    target_subsegment: z.string().trim().max(100),
    missing: csv, //                                     column-backed field keys with no current value
    ids: csv.pipe(z.array(z.string().regex(/^\d+$/)).max(1000)),
    // Factors website/app activity (factors_domains; scraper and internal traffic never count)
    visited_within_days: num, //                         website session in the last N days
    app_within_days: num, //                             activity in our product (app_hosts in clients/company.json) in the last N days
    viewed: csv.pipe(z.array(z.enum(PAGE_CLASSES))), //  viewed any of these page types (window: visited_within_days, default 30)
    trend: csv.pipe(z.array(z.enum(["new", "surging", "steady", "cooling", "dark"]))),
    min_visitors: num, //                                distinct visitors in 90 days
    not_contacted_days: num, //                          HubSpot last contacted more than N days ago, or never (every account; synced daily)
    no_open_deal: bool, //                               Factors visitors only: HubSpot shows no open deal (prefer crm_stage)
    owner: z.union([z.enum(["not_ae", "ae", "none"]), z.string().regex(/^\d{1,20}$/)]), // HubSpot company owner: not_ae = no owner, inactive or non-AE owner
    crm_stage: csv.pipe(z.array(z.enum(CRM_FILTER_VALUES))), // only these HubSpot lifecycle stages; overrides crm_exclude
    crm_exclude: csv.pipe(z.array(z.enum([...CRM_FILTER_VALUES, "none"]))), // hide these; absent = DEFAULT_CRM_EXCLUDE; "none" = hide nothing
    from_factors: bool, //                               added to the TAM by the Factors ICP gate
    found_by: csv.pipe(z.array(z.enum(["factors", "hubspot", "storeleads_new", "funding", "champion", "sales_call", "signup"]))), // added automatically by these sources
    raised_within_days: num, //                          latest funding round in the last N days
    headcount_growth_min: num, //                        12-month headcount growth at least this fraction (0.2 = +20%)
    buyer_team_max: num, //                              buyer-team headcount at most N (0 = no such team yet; company.json buyer_departments)
    lost_to: csv.pipe(z.array(z.string().refine((v) => v === "any" || (LOST_TO_VALUES as readonly string[]).includes(v), "unknown tool"))), // latest closed-lost deal went to this tool (rep field or the real lost-to from calls; alternatives such as manual too)
    lost_reason: csv.pipe(z.array(z.enum([...LOST_REASONS, "winback", "any"]))), // real reason on the latest lost deal (call-intel.ts); winback = WINBACK_REASONS
    lost_differs: bool, //                               the real lost reason isn't what the rep's picklist says
    revisit_within_days: num, //                         lost deal's revisit date falls in the next N days (or is up to 90 days overdue)
    pain: csv.pipe(z.array(z.enum(PAIN_TAGS))), //       any of these pain tags on their calls
    integration_gap: csv.pipe(z.array(z.string().regex(SLUG_PATTERN).or(z.literal("any")))), // asked for one of these integrations (slugs in integrations.ts) or any
    integration_shipped: z.enum(["true", "false", "1", "0"]).transform((v) => v === "true" || v === "1"), //                        asked for an integration that is now in the shipped registry (app_settings integrations_shipped)
    renewal_within_days: num, //                        competitor renewal (rep-entered, stated on a call, or the estimated anniversary) in the next N days
    renewal_stated: bool, //                             the renewal date is one they told us (deal field or call), not an anniversary estimate
    on_competitor: bool, //                              runs a competitor we know of from a lost deal or a call (call-intel.ts)
    call_evaluated: bool, //                             compared us with another tool on a call (last 18 months)
    call_within_days: num, //                            a sales call / cc: summary about them in the last N days
    added_within_days: num, //                           added to the TAM in the last N days
    breakout: bool, //                                   new store with a growth reason (store-signals.ts)
    money_hire_within_days: num, //                      a buyer-title leader (money-titles.ts) started in the last N days (GetLeads)
    champion: bool, //                                   a contact from one of our customers works here now
    followers_min: num, //                               biggest social following (Instagram or Store Leads networks) at least N
    audience_ratio_min: num, //                          followers per $1M of estimated annual sales at least N (celebrity / creator stores)
    li_seen_days: num, //                                at least one LinkedIn ad impression in the last N days (Factors, ad-impressions.ts)
    li_unseen_days: num, //                              no LinkedIn ad impression in the last N days
    li_impressions_min: num, //                          at least N LinkedIn impressions in the li_seen_days window (default 90)
    never_visited: bool, //                              no website session in Factors and no TAM-sheet visit flag
    never_contacted: bool, //                            HubSpot has never logged a touch (no last-contacted date)
    fit_subsegment: bool, //                             ecom sub-segment where our customers over-index (FIT_LIFT × the ecom average; live)
    employees_max: num, //                               leave out companies whose employee band starts above N (10000 drops "10,001+"; no band = kept)
    intent_min: num, //                                  stored why-now intent points at least N (why-now weights minus background-only ones; /top uses 3)
    reason: csv.pipe(z.array(z.enum(Object.keys(W) as [WhyNowKey, ...WhyNowKey[]]))), // earns any of these why-now reasons (stored why_now_keys)
    root_domain: bool, //                                the brand's own domain, not a subdomain of a bigger organisation (store.fifa.com)
    status: z.enum(["active", "candidate", "rejected"]), // default active; candidates are Factors adds awaiting review
    signup_within_days: num, //                          someone there signed up for our free product in the last N days (signups.ts)
    app_score_min: num, //                               the product's score on the signup's HubSpot contact is at least N (hubspot.json signup_fields.score)
    app_flag: bool, //                                   the product's yes/no on the signup's HubSpot contact (signup_fields.flag)
    store_growth: bool, //                               established store growing: traffic jump, Plus upgrade, re-platform, trending (store-refresh.ts)
    flag: csv.pipe(z.array(z.enum(REP_FLAGS))), //       only accounts a teammate flagged with one of these (flags.ts)
    flag_hide: csv.pipe(z.array(z.enum([...REP_FLAGS, "none"]))), // hide these flags; absent = bad_fit; not_now hides for NOT_NOW_DAYS
    ecom_revenue_max: num, //                            e-commerce accounts only: sales estimate at most N (SaaS rows unaffected)
    sort: z.enum(["top", "why_now", "revenue_desc", "revenue_asc", "name", "store_newest", "updated", "last_visit", "intent", "added_newest", "hire_newest", "renewal_soonest", "audience", "li_impressions"]),
  })
  .partial();

export type Filters = z.infer<typeof FilterSchema>;

/** Parses URLSearchParams / a plain object; unknown keys are rejected (not ignored). */
export function parseFilters(input: URLSearchParams | Record<string, unknown>): { ok: true; filters: Filters } | { ok: false; error: string } {
  const obj: Record<string, unknown> = {};
  const entries = input instanceof URLSearchParams ? [...input.entries()] : Object.entries(input);
  const ignore = new Set(["page", "limit", "format", "play", "segment_slug", "cursor", "view"]);
  for (const [k, v] of entries) {
    if (ignore.has(k) || v === "" || v === undefined || v === null) continue;
    obj[k] = Array.isArray(v) ? v.join(",") : String(v);
  }
  const parsed = FilterSchema.strict().safeParse(obj);
  if (!parsed.success) return { ok: false, error: parsed.error.issues.map((i) => `${i.path.join(".") || "filters"}: ${i.message}`).join("; ") };
  for (const key of parsed.data.missing ?? []) {
    if (!FIELD_BY_KEY.get(key)?.column) return { ok: false, error: `missing: '${key}' is not a filterable field` };
  }
  return { ok: true, filters: parsed.data };
}

/** Serializes filters back to a query string (for links, saved segments, exports). */
export function filtersToParams(f: Filters): URLSearchParams {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) {
    if (v === undefined) continue;
    p.set(k, Array.isArray(v) ? v.join(",") : String(v));
  }
  return p;
}

type DB = Kysely<Database>;

// tam_source written by each ICP-gate source (kept in sync with prospect-sources.ts TAM_SOURCES).
const FOUND_BY: Record<string, string> = {
  factors: "Factors website visit",
  hubspot: "HubSpot company (not in TAM sheet)",
  storeleads_new: "Store Leads new store",
  funding: "Funding announcement",
  champion: "Customer champion moved here",
  sales_call: "Sales call (not in TAM sheet)",
  signup: "Free sign-up (not in TAM sheet)",
};

export function where(f: Filters) {
  return (eb: ExpressionBuilder<Database, "accounts">) => {
    const c: Expression<SqlBool>[] = [];
    if (f.q) {
      const q = f.q.toLowerCase();
      c.push(eb.or([eb("domain", "like", `${escLike(q)}%`), eb("name", "ilike", `%${escLike(q)}%`)]));
    }
    if (f.segment) c.push(eb("tam_segment", "=", f.segment));
    if (f.subsegment?.length) c.push(eb("ecom_subsegment", "in", f.subsegment));
    if (f.industry) c.push(sql<SqlBool>`lower(industry) like ${escLike(f.industry.toLowerCase()) + "%"}`);
    if (f.platform?.length) c.push(sql<SqlBool>`lower(platform) = any(${f.platform.map((p) => p.toLowerCase())}::text[])`);
    if (f.country?.length) c.push(eb("hq_country", "in", f.country));
    if (f.state?.length) c.push(eb("hq_state", "in", f.state));
    // Accounts with only a band (most SaaS) match when the band overlaps the range, so they don't silently drop out.
    if (f.revenue_min !== undefined) c.push(sql<SqlBool>`(revenue_annual_usd >= ${f.revenue_min} or (revenue_annual_usd is null and coalesce(${BAND_CEIL}, 1e15) > ${f.revenue_min}))`);
    if (f.revenue_max !== undefined) c.push(sql<SqlBool>`(revenue_annual_usd <= ${f.revenue_max} or (revenue_annual_usd is null and ${BAND_FLOOR} < ${f.revenue_max}))`);
    if (f.revenue_range?.length) c.push(eb("revenue_range", "in", f.revenue_range));
    if (f.store_age_max_years !== undefined) c.push(sql<SqlBool>`store_created_date > (current_date - make_interval(days => ${Math.round(f.store_age_max_years * 365.25)}))`);
    if (f.store_age_min_years !== undefined) c.push(sql<SqlBool>`store_created_date <= (current_date - make_interval(days => ${Math.round(f.store_age_min_years * 365.25)}))`);
    if (f.store_lt_3y_reported !== undefined) c.push(eb("sig_store_lt_3y", "=", f.store_lt_3y_reported));
    for (const [mode, key, days] of [
      [f.new_leader, "sig_new_leader", 90],
      [f.website_visit, "sig_website_visit", 365],
    ] as const) {
      const reported = sql<SqlBool>`(${sql.ref(key)} is true and coalesce((signal_expires->>${key})::timestamptz, 'infinity') > now())`;
      const dated = sql<SqlBool>`exists (select 1 from observations o where o.account_id = accounts.id and o.field_key = ${key}
          and o.status = 'active' and o.value = 'true'::jsonb and o.event_date >= current_date - ${days}::int)`;
      if (mode === "reported") c.push(reported);
      else if (mode === "dated") c.push(dated);
      else if (mode === "any") c.push(sql<SqlBool>`(${reported} or ${dated})`);
    }
    if (f.lost_to?.length) {
      const tracked = [...LOST_TO_VALUES] as string[];
      c.push(f.lost_to.includes("any")
        ? sql<SqlBool>`(crm_lost_to is not null or lost_reason_to = any(${tracked}::text[]))`
        : sql<SqlBool>`(crm_lost_to = any(${f.lost_to as string[]}::text[]) or lost_reason_to = any(${f.lost_to as string[]}::text[]))`);
    }
    if (f.lost_reason?.length) {
      const reasons = [...new Set(f.lost_reason.flatMap((r) => (r === "winback" ? [...WINBACK_REASONS] : r === "any" ? [...LOST_REASONS] : [r])))];
      c.push(sql<SqlBool>`lost_reason = any(${reasons}::text[])`);
    }
    if (f.lost_differs !== undefined) c.push(f.lost_differs ? sql<SqlBool>`lost_reason_differs is true` : sql<SqlBool>`lost_reason_differs is false`);
    if (f.revisit_within_days !== undefined) c.push(sql<SqlBool>`lost_revisit between current_date - 90 and current_date + ${Math.round(f.revisit_within_days)}::int`);
    if (f.pain?.length) c.push(sql<SqlBool>`call_pain_tags && ${f.pain as string[]}::text[]`);
    if (f.integration_gap?.length) {
      c.push(f.integration_gap.includes("any") ? sql<SqlBool>`cardinality(integration_gaps) > 0` : sql<SqlBool>`integration_gaps && ${f.integration_gap}::text[]`);
    }
    if (f.integration_shipped !== undefined) c.push(f.integration_shipped ? sql<SqlBool>`integration_gaps && ${SHIPPED_SLUGS}` : sql<SqlBool>`not (integration_gaps && ${SHIPPED_SLUGS})`);
    if (f.renewal_within_days !== undefined) c.push(sql<SqlBool>`${NEXT_RENEWAL} <= current_date + ${Math.round(f.renewal_within_days)}::int`);
    if (f.renewal_stated !== undefined) c.push(f.renewal_stated ? sql<SqlBool>`(crm_competitor_renewal is not null or call_renewal_basis = 'stated')` : sql<SqlBool>`not (crm_competitor_renewal is not null or call_renewal_basis = 'stated')`);
    if (f.on_competitor !== undefined) c.push(f.on_competitor ? ON_COMPETITOR : sql<SqlBool>`not ${ON_COMPETITOR}`);
    if (f.call_evaluated !== undefined) c.push(f.call_evaluated ? sql<SqlBool>`call_evaluating is not null` : sql<SqlBool>`call_evaluating is null`);
    if (f.call_within_days !== undefined) c.push(sql<SqlBool>`call_last_at > current_date - ${Math.round(f.call_within_days)}::int`);
    if (f.added_within_days !== undefined) c.push(sql<SqlBool>`accounts.created_at > now() - make_interval(days => ${Math.round(f.added_within_days)})`);
    if (f.breakout !== undefined) c.push(f.breakout ? sql<SqlBool>`store_breakout is not null` : sql<SqlBool>`store_breakout is null`);
    if (f.money_hire_within_days !== undefined) c.push(sql<SqlBool>`money_hire_start > current_date - ${Math.round(f.money_hire_within_days)}::int`);
    if (f.champion !== undefined) c.push(f.champion ? sql<SqlBool>`champion_name is not null` : sql<SqlBool>`champion_name is null`);
    if (f.followers_min !== undefined) c.push(sql<SqlBool>`${AUDIENCE} >= ${f.followers_min}`);
    if (f.audience_ratio_min !== undefined) c.push(sql<SqlBool>`${AUDIENCE_RATIO} >= ${f.audience_ratio_min}`);
    if (f.employees_max !== undefined) c.push(sql<SqlBool>`coalesce(nullif(regexp_replace(split_part(employee_range, '-', 1), '[^0-9]', '', 'g'), '')::bigint, 0) <= ${f.employees_max}`);
    if (f.ecom_revenue_max !== undefined) c.push(sql<SqlBool>`(tam_segment is distinct from 'ecommerce' or revenue_sort is null or revenue_sort <= ${f.ecom_revenue_max})`);
    if (f.signup_within_days !== undefined) c.push(sql<SqlBool>`signup_at > now() - make_interval(days => ${Math.round(f.signup_within_days)})`);
    if (f.app_score_min !== undefined) c.push(sql<SqlBool>`app_score >= ${f.app_score_min}`);
    if (f.app_flag !== undefined) c.push(f.app_flag ? sql<SqlBool>`app_flag is true` : sql<SqlBool>`app_flag is not true`);
    if (f.store_growth !== undefined) c.push(f.store_growth ? sql<SqlBool>`store_growth is not null` : sql<SqlBool>`store_growth is null`);
    if (f.flag?.length) c.push(sql<SqlBool>`rep_flag = any(${f.flag as string[]}::text[])`);
    else c.push(flagHide(f.flag_hide ?? ["bad_fit"]));
    if (f.intent_min !== undefined) c.push(sql<SqlBool>`why_now_intent >= ${f.intent_min}`);
    if (f.reason?.length) c.push(sql<SqlBool>`why_now_keys && ${f.reason as string[]}::text[]`);
    if (f.root_domain !== undefined) c.push(f.root_domain ? ROOT_DOMAIN : sql<SqlBool>`not ${ROOT_DOMAIN}`);
    if (f.li_seen_days !== undefined || f.li_impressions_min !== undefined) {
      const days = Math.round(f.li_seen_days ?? 90);
      c.push(sql<SqlBool>`coalesce((select sum(i.impressions) from ad_impressions i where i.account_id = accounts.id and i.network = 'linkedin'
        and i.impressions > 0 and i.day_to > current_date - ${days}::int), 0) >= ${Math.max(1, f.li_impressions_min ?? 1)}`);
    }
    if (f.li_unseen_days !== undefined) c.push(sql<SqlBool>`not exists (select 1 from ad_impressions i where i.account_id = accounts.id and i.network = 'linkedin'
        and i.impressions > 0 and i.day_to > current_date - ${Math.round(f.li_unseen_days)}::int)`);
    if (f.never_visited !== undefined) c.push(f.never_visited ? sql<SqlBool>`not ${EVER_VISITED}` : EVER_VISITED);
    if (f.never_contacted !== undefined) c.push(f.never_contacted ? sql<SqlBool>`crm_last_contacted is null` : sql<SqlBool>`crm_last_contacted is not null`);
    if (f.fit_subsegment !== undefined) c.push(f.fit_subsegment ? sql<SqlBool>`ecom_subsegment in (${FIT_SUBSEGMENTS})` : sql<SqlBool>`ecom_subsegment not in (${FIT_SUBSEGMENTS})`);
    if (f.competitor?.length) {
      c.push(eb.or(f.competitor.map((comp) => sql<SqlBool>`competitor_tech->>${comp} in ('confirmed','likely')`)));
    }
    for (const key of ["has_currency_selector", "has_pricing_page", "has_demo_cta", "has_signup_cta", "hit_any_signal"] as const) {
      if (f[key] !== undefined) c.push(eb(key, "=", f[key]!));
    }
    if (f.intl === "currency") c.push(eb("has_currency_selector", "=", true));
    if (f.saas_motion) c.push(eb({ demo: "has_demo_cta", signup: "has_signup_cta", pricing: "has_pricing_page" }[f.saas_motion] as "has_demo_cta", "=", true));
    if (f.not_contacted_days !== undefined) c.push(sql<SqlBool>`(crm_last_contacted is null or crm_last_contacted < now() - make_interval(days => ${Math.round(f.not_contacted_days)}))`);
    if (f.target_subsegment) c.push(eb("target_subsegment", "=", f.target_subsegment));
    for (const key of f.missing ?? []) c.push(eb(sql.ref(FIELD_BY_KEY.get(key)!.column!) as never, "is", null));
    if (f.ids?.length) c.push(eb("id", "in", f.ids));
    c.push(eb("tam_status", "=", f.status ?? "active"));
    c.push(crmWhere(f));
    if (f.owner) {
      const isAe = sql<SqlBool>`exists (select 1 from crm_owners o where o.owner_id = accounts.crm_owner_id and o.is_ae)`;
      if (f.owner === "not_ae") c.push(sql<SqlBool>`(crm_owner_id is null or not ${isAe})`);
      else if (f.owner === "ae") c.push(isAe);
      else if (f.owner === "none") c.push(sql<SqlBool>`crm_owner_id is null`);
      else c.push(eb("crm_owner_id", "=", f.owner));
    }
    if (f.from_factors !== undefined) c.push(f.from_factors ? eb("tam_source", "=", "Factors website visit") : sql<SqlBool>`tam_source is distinct from 'Factors website visit'`);
    if (f.found_by?.length) c.push(eb("tam_source", "in", f.found_by.map((k) => FOUND_BY[k])));
    if (f.raised_within_days !== undefined) c.push(sql<SqlBool>`latest_funding_date > current_date - ${Math.round(f.raised_within_days)}::int`);
    if (f.headcount_growth_min !== undefined) c.push(sql<SqlBool>`headcount_growth_12m >= ${f.headcount_growth_min}`);
    if (f.buyer_team_max !== undefined) c.push(sql<SqlBool>`buyer_team_size <= ${f.buyer_team_max}`);
    const act: ReturnType<typeof sql<SqlBool>>[] = [];
    const win = f.visited_within_days ?? 30;
    if (f.visited_within_days !== undefined) act.push(sql<SqlBool>`f.web_last_visit > now() - make_interval(days => ${Math.round(f.visited_within_days)})`);
    if (f.app_within_days !== undefined) act.push(sql<SqlBool>`f.app_last_seen > now() - make_interval(days => ${Math.round(f.app_within_days)})`);
    if (f.viewed?.length) act.push(sql<SqlBool>`exists (select 1 from web_events w where w.domain = f.domain and w.page_class = any(${f.viewed}::text[])
      and w.surface in ('web','app') and w.ts > now() - make_interval(days => ${Math.round(win)}))`);
    if (f.trend?.length) act.push(sql<SqlBool>`f.trend = any(${f.trend}::text[])`);
    if (f.min_visitors !== undefined) act.push(sql<SqlBool>`f.visitors_90d >= ${f.min_visitors}`);
    if (f.no_open_deal !== undefined) act.push(f.no_open_deal ? sql<SqlBool>`coalesce(f.crm_open_deals, 0) = 0` : sql<SqlBool>`f.crm_open_deals > 0`);
    if (act.length) {
      const factors = sql<SqlBool>`exists (select 1 from factors_domains f where f.account_id = accounts.id and f.quality = 'ok' and ${sql.join(act, sql` and `)})`;
      // A 12-month window also counts the TAM sheet's site-visit flag: Factors history only starts 2026-09-27.
      const yearOnly = f.visited_within_days !== undefined && f.visited_within_days >= 365 && act.length === 1;
      c.push(yearOnly ? sql<SqlBool>`(${factors} or (sig_website_visit is true and coalesce((signal_expires->>'sig_website_visit')::timestamptz, 'infinity') > now()))` : factors);
    }
    return eb.and(c);
  };
}

// Teammates' flags (flags.ts): "bad fit" leaves every list until cleared; "not now" leaves the lists that hide it for
// NOT_NOW_DAYS; "wrong data" stays visible (it's a request to fix the record, not to hide it).
function flagHide(hide: readonly string[]) {
  const c: ReturnType<typeof sql<SqlBool>>[] = [];
  if (hide.includes("bad_fit")) c.push(sql<SqlBool>`rep_flag is distinct from 'bad_fit'`);
  if (hide.includes("wrong_data")) c.push(sql<SqlBool>`rep_flag is distinct from 'wrong_data'`);
  if (hide.includes("not_now")) c.push(sql<SqlBool>`not (rep_flag is not distinct from 'not_now' and rep_flag_at > now() - interval '${sql.raw(String(NOT_NOW_DAYS))} days')`);
  return c.length ? sql<SqlBool>`(${sql.join(c, sql` and `)})` : sql<SqlBool>`true`;
}

/** True when a filter set can return current customers (crm_exclude=none, crm_stage=customer, …). The read API
 * refuses these for keys without the customers scope (apikeys.ts). */
export function showsCustomers(f: Filters): boolean {
  if (f.crm_stage?.length) return f.crm_stage.includes("customer");
  return !crmExcluded(f).includes("customer");
}

/** Stages hidden by a filter set (crm_stage, when set, shows only those stages instead). */
export function crmExcluded(f: Filters): string[] {
  if (f.crm_stage?.length) return [];
  return (f.crm_exclude ?? DEFAULT_CRM_EXCLUDE).filter((s) => s !== "none");
}

// Customers, open deals and the other off-limits stages are hidden unless the filter says otherwise,
// so no list or export reaches them by accident.
function crmWhere(f: Filters) {
  const pick = f.crm_stage?.length ? f.crm_stage : crmExcluded(f);
  const stages = pick.filter((s) => s !== "not_in_hubspot");
  const none = pick.includes("not_in_hubspot");
  if (f.crm_stage?.length) {
    return stages.length
      ? sql<SqlBool>`(crm_lifecycle = any(${stages}::text[])${none ? sql` or crm_lifecycle is null` : sql``})`
      : sql<SqlBool>`crm_lifecycle is null`;
  }
  if (!stages.length) return none ? sql<SqlBool>`crm_lifecycle is not null` : sql<SqlBool>`true`;
  return none
    ? sql<SqlBool>`(crm_lifecycle is not null and crm_lifecycle <> all(${stages}::text[]))`
    : sql<SqlBool>`(crm_lifecycle is null or crm_lifecycle <> all(${stages}::text[]))`;
}

// Lower bound of a band like "10M-25M" in USD, so band-only (SaaS) rows still sort by size.
const BAND_FLOOR = sql`(case
  when revenue_range ~* '^\\$?[0-9.]+\\s*[kmb]' then substring(revenue_range from '^\\$?([0-9.]+)')::numeric
    * case lower(substring(revenue_range from '^\\$?[0-9.]+\\s*([kmbKMB])')) when 'k' then 1e3 when 'm' then 1e6 else 1e9 end
end)`;

// Upper bound of a band like "10M-25M" in USD (null for open-ended bands such as "500M+").
const BAND_CEIL = sql`(case
  when revenue_range ~* '-\\s*\\$?[0-9.]+\\s*[kmb]' then substring(revenue_range from '-\\s*\\$?([0-9.]+)')::numeric
    * case lower(substring(revenue_range from '-\\s*\\$?[0-9.]+\\s*([kmbKMB])')) when 'k' then 1e3 when 'm' then 1e6 else 1e9 end
end)`;

// Audience vs sales: a store with millions of followers on a small Store Leads sales estimate is usually a
// celebrity or creator brand, and those out-earn their estimate and surge fast. Followers = Instagram or the
// biggest Store Leads network; sales under $100K count as $100K so a missing estimate doesn't divide by zero.
export const AUDIENCE = sql<number>`greatest(coalesce(instagram_followers::numeric, 0), coalesce(social_followers_max, 0))`;
export const AUDIENCE_RATIO = sql<number>`(${AUDIENCE} / greatest(coalesce(revenue_annual_usd::numeric, 0) / 1e6, 0.1))`;
// Ever on our website: a Factors web session (history starts 2026-09-27) or the TAM sheet's 12-month visit flag.
const EVER_VISITED = sql<SqlBool>`(sig_website_visit is true or exists (select 1 from factors_domains f where f.account_id = accounts.id and f.web_first_visit is not null))`;

// Ecom sub-segments where our customers over-index. Customers per account among $2M+ stores, per sub-segment, at
// least FIT_LIFT × the ecom average; computed live so it moves as we win. "Other" and blanks never count;
// sub-segments under 300 accounts are too small to trust.
export const FIT_LIFT = 1.25;
const FIT_BASE = sql`s.tam_status = 'active' and s.tam_segment = 'ecommerce' and s.revenue_annual_usd >= 2000000`;
const FIT_SUBSEGMENTS = sql`select s.ecom_subsegment from accounts s
  where ${FIT_BASE} and coalesce(s.ecom_subsegment, '') not in ('', 'Other')
  group by s.ecom_subsegment
  having count(*) >= 300 and count(*) filter (where s.crm_lifecycle = 'customer')::numeric / count(*) >=
    ${sql.lit(FIT_LIFT)} * (select count(*) filter (where s.crm_lifecycle = 'customer')::numeric / nullif(count(*), 0) from accounts s where ${FIT_BASE})`;

/** The best-fit sub-segments right now, with customers per 1K accounts (shown on the play card). */
export async function fitSubsegments(db: DB): Promise<{ subsegment: string; per_k: number }[]> {
  const r = await sql<{ subsegment: string; per_k: number }>`
    select s.ecom_subsegment as subsegment, round(1000.0 * count(*) filter (where s.crm_lifecycle = 'customer') / count(*), 1)::float as per_k
    from accounts s where ${FIT_BASE} and s.ecom_subsegment in (${FIT_SUBSEGMENTS})
    group by 1 order by 2 desc`.execute(db);
  return r.rows;
}

// LinkedIn impressions in the last 90 days, for the li_impressions sort and the Primer/full exports.
export const LI_IMPRESSIONS_90D = sql<number>`coalesce((select sum(i.impressions) from ad_impressions i where i.account_id = accounts.id
  and i.network = 'linkedin' and i.impressions > 0 and i.day_to > current_date - 90), 0)`;

const ROOT_DOMAIN = sql<SqlBool>`(domain ~ '^[^.]+\\.[^.]+$' or domain ~ '^[^.]+\\.(co|com|net|org)\\.[a-z]{2}$')`;

// The competitor we know they run: the tool on their latest lost deal, else the one they named on a call.
// Alternatives (manual, in-house, an agency: clients/company.json) aren't software contracts, so they have no renewal.
// The real lost-to from the lost-deal read (calls + rep notes) beats the rep's competitor field (why-now.ts knownTool).
// Config slugs are inlined as array literals (so these stay plain SQL the planner can fold); slugArray() refuses
// anything but a lowercase slug, on top of the check when clients/company.json is read.
const slugArray = (keys: readonly string[]) => {
  for (const k of keys) if (!/^[a-z][a-z0-9_]*$/.test(k)) throw new Error(`refusing to put "${k}" into SQL: not a plain slug`);
  return sql.lit(`{${keys.join(",")}}`);
};
const REAL_LOST_TO = sql`(case when lost_reason_to = any(${slugArray(COMPETITORS)}::text[]) then lost_reason_to end)`;
const ALTERNATIVES = slugArray(Object.keys(toolNames()).filter((k) => !COMPETITORS.includes(k)));
const NOT_ALTERNATIVE = (col: "crm_lost_to" | "call_tool") => sql`not (${sql.ref(col)} = any(${ALTERNATIVES}::text[]))`;
const SOFTWARE_TOOL = sql`coalesce(${REAL_LOST_TO}, case when ${NOT_ALTERNATIVE("crm_lost_to")} then crm_lost_to end, case when ${NOT_ALTERNATIVE("call_tool")} then call_tool end)`;
export const ON_COMPETITOR = sql<SqlBool>`(${SOFTWARE_TOOL} is not null)`;

// Next competitor renewal. A date they gave us wins while it's ahead (the rep-entered deal field, then one
// stated on a call); otherwise the next anniversary of the best anchor: that date, the loss, or the call where
// they named the tool. Without exact dates, an account that went with a competitor most likely started it about
// when it would have started with us, so that date anchors the yearly renewal. Null = no software competitor known.
const RENEWAL_ANCHOR = sql`coalesce(crm_competitor_renewal, case when call_renewal_basis = 'stated' then call_renewal end,
  case when ${NOT_ALTERNATIVE("crm_lost_to")} then crm_lost_at end, case when ${REAL_LOST_TO} is not null then lost_reason_at end, call_renewal)`;
export const NEXT_RENEWAL = sql<Date | null>`(case
  when ${SOFTWARE_TOOL} is null then null
  when crm_competitor_renewal >= current_date then crm_competitor_renewal
  when call_renewal_basis = 'stated' and call_renewal >= current_date then call_renewal
  when ${RENEWAL_ANCHOR} is not null then
    (${RENEWAL_ANCHOR} + make_interval(years => extract(year from age(current_date, ${RENEWAL_ANCHOR}))::int + 1))::date
end)`;

// The shipped-integration registry (app_settings integrations_shipped, a JSON array) as SQL. SHIPPED_SLUGS is uncorrelated,
// so Postgres evaluates it once and the GIN index on integration_gaps still serves `&&`.
const SHIPPED_JSON = sql`(case when jsonb_typeof(s.value) = 'array' then s.value else '[]'::jsonb end)`;
const SHIPPED_SLUGS = sql<string[]>`(select coalesce(array_agg(e->>'slug'), '{}'::text[]) from app_settings s, jsonb_array_elements(${SHIPPED_JSON}) e where s.key = ${sql.lit(SHIPPED_SETTING)})`;
/** Per row: which of the account's gaps are shipped, with dates, for the why-now tag. Null when none. */
const INTEGRATION_SHIPPED = sql<ShippedIntegration[] | null>`(select jsonb_agg(jsonb_build_object('slug', e->>'slug', 'shipped_at', e->>'shipped_at', 'note', coalesce(e->>'note', '')))
  from app_settings s, jsonb_array_elements(${SHIPPED_JSON}) e where s.key = ${sql.lit(SHIPPED_SETTING)} and e->>'slug' = any(accounts.integration_gaps))`;

const pts = (cond: ReturnType<typeof sql>, w: number) => sql`(case when ${cond} then ${sql.lit(w)} else 0 end)`;

// The why-now weights as named SQL conditions (why-now.ts whyNow() renders the same rules as tags; keep them in step).
// Factors columns come from `fx`, a lateral join (WHY_NOW_FACTORS_JOIN) over the account's clean-traffic Factors row.
// The daily jobs store the result on the account (priority.ts refreshWhyNow, migration 0017); the why_now sort and /top
// read the stored columns, because computing this per request over 186K accounts took ~4.4 s.
// Background facts: they rank accounts but don't count toward intent (/top needs TOP_MIN_INTENT intent points).
// new_store is here because a breakout (2) only exists for new stores, so new_store + breakout was one fact counted twice
// and put hundreds of cold stores on /top with no engagement. A breakout store still qualifies with one more signal.
export const WHY_NOW_INFO_KEYS: readonly WhyNowKey[] = ["competitor", "young_store", "headcount", "intl", "new_store"];
export const WHY_NOW_FACTORS_JOIN = sql`left join lateral (select f.web_last_visit, f.last_high_intent_at, f.last_high_intent_class, f.app_last_seen, f.trend
  from factors_domains f where f.account_id = accounts.id and f.quality = 'ok' order by f.web_last_visit desc nulls last limit 1) fx on true`;
export const WHY_NOW_PARTS: { key: WhyNowKey; cond: ReturnType<typeof sql> }[] = [
  { key: "visit14", cond: sql`fx.web_last_visit > now() - interval '14 days'` },
  { key: "visit30", cond: sql`fx.web_last_visit > now() - interval '30 days' and fx.web_last_visit <= now() - interval '14 days'` },
  { key: "high_intent", cond: sql`fx.last_high_intent_at > now() - interval '30 days' and fx.last_high_intent_class is not null` },
  { key: "app", cond: sql`fx.app_last_seen > now() - interval '30 days'` },
  { key: "surging", cond: sql`fx.trend in ('surging', 'new')` },
  { key: "renewal", cond: sql`${NEXT_RENEWAL} between current_date and current_date + ${sql.lit(RENEWAL_WINDOW_DAYS)}` },
  { key: "lost", cond: sql`(crm_lost_to is not null or ${REAL_LOST_TO} is not null or lost_reason = any(${slugArray(WINBACK_REASONS)}::text[]))` },
  { key: "evaluated", cond: sql`call_evaluating is not null` },
  { key: "integration_shipped", cond: sql`integration_gaps && ${SHIPPED_SLUGS}` },
  { key: "money_hire", cond: sql`money_hire_start > current_date - ${sql.lit(MONEY_HIRE_DAYS)}` },
  { key: "champion", cond: sql`champion_name is not null` },
  { key: "breakout", cond: sql`store_breakout is not null` },
  { key: "audience", cond: sql`tam_segment = 'ecommerce' and ${AUDIENCE} >= ${sql.lit(AUDIENCE_TAG.followers)} and ${AUDIENCE_RATIO} >= ${sql.lit(AUDIENCE_TAG.ratio)}` },
  { key: "new_store", cond: sql`tam_source = 'Store Leads new store' and accounts.created_at > now() - interval '30 days'` },
  { key: "competitor", cond: sql`exists (select 1 from jsonb_each_text(competitor_tech) e where e.value in ('confirmed', 'likely') and e.key is distinct from crm_lost_to and e.key is distinct from ${REAL_LOST_TO})` },
  { key: "new_leader", cond: sql`sig_new_leader is true and coalesce((signal_expires->>'sig_new_leader')::timestamptz, 'infinity') > now()
      and not coalesce(money_hire_start > current_date - ${sql.lit(MONEY_HIRE_DAYS)}, false)` },
  { key: "raised", cond: sql`latest_funding_date > current_date - 365` },
  { key: "young_store", cond: sql`store_created_date > current_date - 1096` },
  { key: "headcount", cond: sql`headcount_growth_12m >= 0.2` },
  { key: "intl", cond: sql`has_currency_selector is true` },
  { key: "signup", cond: sql`signup_at > now() - interval '${sql.raw(String(SIGNUP_DAYS))} days'` },
  { key: "store_growth", cond: sql`store_growth is not null` },
];
const sumParts = (parts: typeof WHY_NOW_PARTS) => sql<number>`(${sql.join(parts.map((p) => pts(sql`coalesce(${p.cond}, false)`, W[p.key])), sql` + `)})`;
/** Sum of every weight (needs WHY_NOW_FACTORS_JOIN in the FROM). */
export const WHY_NOW_SCORE_LIVE = sumParts(WHY_NOW_PARTS);
/** Same, without the background-only weights. */
export const WHY_NOW_INTENT_LIVE = sumParts(WHY_NOW_PARTS.filter((p) => !WHY_NOW_INFO_KEYS.includes(p.key)));
/** The keys earned, as text[]. */
export const WHY_NOW_KEYS_LIVE = sql<string[]>`array_remove(array[${sql.join(WHY_NOW_PARTS.map((p) => sql`case when coalesce(${p.cond}, false) then ${sql.lit(p.key)} end`))}]::text[], null)`;
// The size bands where the company wins most (clients/company.json best_fit_bands), the /top tiebreak. 1 = in a band.
// Read when this module loads, like the competitor list.
const BANDS = bestFitBands();
export const BEST_FIT_SIZE = BANDS.length
  ? sql<number>`(case when ${sql.join(BANDS.map((b) => sql`(tam_segment = ${sql.lit(b.segment)} and revenue_sort between ${sql.lit(b.min)} and ${sql.lit(b.max)})`), sql` or `)} then 1 else 0 end)`
  : sql<number>`(0)::int`; // an expression, not a bare 0: ORDER BY 0 would mean column position 0
/** The stored score (refreshed by the daily jobs). */
export const WHY_NOW_SCORE = sql<number>`accounts.why_now_score`;

/** Distinct e-comm sub-segments for the filter dropdown. */
export async function subsegmentOptions(db: DB): Promise<string[]> {
  const rows = await db
    .selectFrom("accounts")
    .select("ecom_subsegment")
    .distinct()
    .where("ecom_subsegment", "is not", null)
    .where("ecom_subsegment", "<>", "")
    .orderBy("ecom_subsegment")
    .execute();
  return rows.map((r) => r.ecom_subsegment!);
}

/** Store platforms with at least 100 accounts, most common first, for the filter dropdown. */
export async function platformOptions(db: DB): Promise<string[]> {
  const rows = await db
    .selectFrom("accounts")
    .select("platform")
    .where("platform", "is not", null)
    .where("platform", "<>", "")
    .groupBy("platform")
    .having(sql`count(*)`, ">=", 100)
    .orderBy(sql`count(*)`, "desc")
    .execute();
  return rows.map((r) => r.platform!);
}

/** HubSpot owners with accounts in the TAM, AEs first, with how many TAM accounts each owns. */
export async function ownerOptions(db: DB) {
  return db
    .selectFrom("crm_owners as o")
    .innerJoin("accounts as a", "a.crm_owner_id", "o.owner_id")
    .select(["o.owner_id", "o.name", "o.email", "o.is_ae", "o.active", sql<number>`count(*)::int`.as("accounts")])
    .where("a.tam_status", "=", "active")
    .groupBy(["o.owner_id", "o.name", "o.email", "o.is_ae", "o.active"])
    .orderBy("o.is_ae", "desc")
    .orderBy("o.active", "desc")
    .orderBy(sql`count(*)`, "desc")
    .execute();
}

/** Owner name and AE flag for the current row, as correlated subqueries. */
const OWNER = <T,>(col: "name" | "is_ae") => sql<T | null>`(select ${sql.ref(`o.${col}`)} from crm_owners o where o.owner_id = accounts.crm_owner_id)`;

export const LIST_COLUMNS = [
  "id", "domain", "name", "tam_segment", "ecom_subsegment", "industry", "platform", "hq_country",
  "revenue_annual_usd", "revenue_range", "store_created_date", "sig_new_leader", "sig_website_visit",
  "sig_store_lt_3y", "competitor_tech", "signal_expires", "has_currency_selector", "updated_at", "provenance", "crm_lifecycle", "crm_owner_id",
  "crm_lost_to", "crm_lost_at", "crm_competitor_renewal", "latest_funding_date", "latest_funding_stage", "headcount_growth_12m",
  "call_tool", "call_renewal_basis", "call_evaluating", "call_last_at", "store_breakout", "tam_source", "created_at",
  "lost_reason", "lost_reason_to", "lost_reason_at", "lost_revisit", "call_pain_tags",
  "money_hire_name", "money_hire_title", "money_hire_start", "champion_name", "champion_title", "champion_from",
  "instagram_followers", "social_followers_max",
  "crm_last_contacted", "crm_company_id", "why_now_score", "why_now_intent", "hq_state", "linkedin_url", "revenue_sort",
  "store_growth", "signup_at", "app_score", "app_flag", "rep_flag",
] as const;

/** One column of the account's (clean-traffic) Factors activity, as a correlated subquery. */
export const ACTIVITY = (col: string) => sql`(select ${sql.ref(`f.${col}`)} from factors_domains f where f.account_id = accounts.id and f.quality = 'ok' limit 1)`;

export async function searchAccounts(db: DB, f: Filters, page = 1, limit = 50) {
  const lim = Math.min(Math.max(limit, 1), 200);
  const off = (Math.max(page, 1) - 1) * lim;
  let q = db
    .selectFrom("accounts")
    .select([...LIST_COLUMNS])
    .select([
      ACTIVITY("web_last_visit").as("web_last_visit"),
      ACTIVITY("web_sessions_30d").as("web_sessions_30d"),
      ACTIVITY("app_last_seen").as("app_last_seen"),
      ACTIVITY("last_high_intent_class").as("last_high_intent_class"),
      ACTIVITY("last_high_intent_at").as("last_high_intent_at"),
      ACTIVITY("trend").as("trend"),
      ACTIVITY("intent_score").as("intent_score"),
      OWNER<string>("name").as("owner_name"),
      OWNER<boolean>("is_ae").as("owner_is_ae"),
      NEXT_RENEWAL.as("next_renewal"),
      INTEGRATION_SHIPPED.as("integration_shipped"),
    ])
    .where(where(f));
  switch (f.sort ?? "revenue_desc") {
    case "top": q = q.orderBy(sql`${WHY_NOW_SCORE} desc nulls last`).orderBy(sql`${BEST_FIT_SIZE} desc`).orderBy(sql`revenue_sort desc nulls last`).orderBy("id"); break; // /top: ties go to the best-fit size band
    case "why_now": q = q.orderBy(sql`${WHY_NOW_SCORE} desc nulls last`).orderBy(sql`revenue_sort desc nulls last`).orderBy("id"); break; // stored, refreshed daily
    case "revenue_desc": q = q.orderBy(sql`revenue_sort desc nulls last`).orderBy("id"); break; // indexed (migration 0017)
    case "revenue_asc": q = q.orderBy(sql`revenue_sort asc nulls last`).orderBy("id"); break;
    case "name": q = q.orderBy(sql`coalesce(name, domain)`).orderBy("id"); break;
    case "store_newest": q = q.orderBy(sql`store_created_date desc nulls last`).orderBy("id"); break;
    case "updated": q = q.orderBy("updated_at", "desc").orderBy("id"); break;
    case "last_visit": q = q.orderBy(sql`${ACTIVITY("web_last_visit")} desc nulls last`).orderBy("id"); break;
    case "audience": q = q.orderBy(sql`${AUDIENCE_RATIO} desc`).orderBy("id"); break;
    case "li_impressions": q = q.orderBy(sql`${LI_IMPRESSIONS_90D} desc`).orderBy(sql`revenue_annual_usd desc nulls last`).orderBy("id"); break;
    case "renewal_soonest": q = q.orderBy(sql`${NEXT_RENEWAL} asc nulls last`).orderBy(sql`${WHY_NOW_SCORE} desc nulls last`).orderBy("id"); break;
    case "added_newest": q = q.orderBy("created_at", "desc").orderBy("id"); break;
    case "hire_newest": q = q.orderBy(sql`money_hire_start desc nulls last`).orderBy(sql`champion_start desc nulls last`).orderBy("id"); break;
    case "intent": q = q.orderBy(sql`${ACTIVITY("intent_score")} desc nulls last`).orderBy(sql`${ACTIVITY("web_last_visit")} desc nulls last`).orderBy("id"); break;
  }
  const t0 = Date.now();
  const [rows, total] = await Promise.all([
    q.limit(lim).offset(off).execute(),
    db.selectFrom("accounts").select((eb) => eb.fn.countAll().as("n")).where(where(f)).executeTakeFirstOrThrow(),
  ]);
  return { rows, total: Number(total.n), page: Math.max(page, 1), limit: lim, ms: Date.now() - t0 };
}

export async function countAccounts(db: DB, f: Filters): Promise<number> {
  const r = await db.selectFrom("accounts").select((eb) => eb.fn.countAll().as("n")).where(where(f)).executeTakeFirstOrThrow();
  return Number(r.n);
}

/** For the active filter set: how many matches lack each key value (shown, never auto-filled). */
export async function missingSummary(db: DB, f: Filters) {
  const r = await db
    .selectFrom("accounts")
    .select([
      sql<number>`count(*)::int`.as("total"),
      sql<number>`count(*) filter (where revenue_annual_usd is null)::int`.as("revenue"),
      sql<number>`count(*) filter (where store_created_date is null)::int`.as("store_created_date"),
      sql<number>`count(*) filter (where platform is null)::int`.as("platform"),
      sql<number>`count(*) filter (where ecom_subsegment is null and tam_segment = 'ecommerce')::int`.as("ecom_subsegment"),
      sql<number>`count(*) filter (where competitor_tech = '{}'::jsonb)::int`.as("competitor_tech_unchecked"),
      sql<number>`count(*) filter (where sig_new_leader is null)::int`.as("new_leader_unknown"),
      sql<number>`count(*) filter (where sig_website_visit is null)::int`.as("website_visit_unknown"),
      sql<number>`count(*) filter (where exists (select 1 from jsonb_each_text(signal_expires) e where e.value::timestamptz < now()))::int`.as("expired_signal_flags"),
    ])
    .where(where(f))
    .executeTakeFirstOrThrow();
  return r;
}

export async function getAccountDetail(db: DB, id: string) {
  if (!/^\d+$/.test(id)) return null;
  const account = await db.selectFrom("accounts").selectAll().where("id", "=", id).executeTakeFirst();
  if (!account) return null;
  const observations = await db
    .selectFrom("observations as o")
    .leftJoin("source_rows as sr", "sr.id", "o.source_row_id")
    .leftJoin("imports as i", "i.id", "sr.import_id")
    .leftJoin("provider_runs as pr", "pr.id", "o.provider_run_id")
    .select([
      "o.id", "o.field_key", "o.value", "o.source_kind", "o.source_name", "o.precedence", "o.observed_at", "o.event_date",
      "o.date_basis", "o.expires_at", "o.source_url", "o.confidence", "o.method", "o.evidence", "o.status",
      "sr.row_number", "i.id as import_id", "i.file_name", "pr.tool_id", "pr.run_id",
    ])
    .where("o.account_id", "=", id)
    .orderBy("o.field_key")
    .orderBy("o.precedence", "desc")
    .orderBy("o.observed_at", "desc")
    .orderBy("o.id", "desc")
    .execute();
  const runs = await db
    .selectFrom("provider_runs")
    .select(["id", "adapter", "tool_id", "status", "run_id", "billed_usd", "billing_settled", "created_at", "finished_at", "error"])
    .where("account_id", "=", id)
    .orderBy("id", "desc")
    .execute();
  const requests = await db.selectFrom("refresh_requests").selectAll().where(sql<SqlBool>`${id}::bigint = any(account_ids)`).orderBy("id", "desc").limit(10).execute();
  const contacts = await db
    .selectFrom("contacts")
    .select(["id", "full_name", "title", "role_bucket", "work_email", "email_status", "linkedin_url", "source", "updated_at"])
    .where("account_id", "=", id)
    .orderBy("updated_at", "desc")
    .limit(25)
    .execute();
  const activity = await db.selectFrom("factors_domains").selectAll().where("account_id", "=", id).executeTakeFirst();
  const recent = activity
    ? await db
        .selectFrom("web_events")
        .select(["ts", "kind", "surface", "path", "page_class", "channel", "seconds"])
        .where("domain", "=", activity.domain)
        .where("kind", "in", ["session", "pageview", "form"])
        .where("surface", "in", ["web", "app"])
        .orderBy("ts", "desc")
        .limit(25)
        .execute()
    : [];
  // The shipped part of their integration gaps, shaped for whyNow() (the account page spreads `account` into it).
  const shipped = parseShipped((await db.selectFrom("app_settings").select("value").where("key", "=", SHIPPED_SETTING).executeTakeFirst())?.value);
  const mine = shipped.filter((e) => account.integration_gaps?.includes(e.slug));
  return { account: { ...account, integration_shipped: mine.length ? mine : null }, observations, runs, requests, contacts, activity, recent };
}

/** Bounded export rows for a filter set; returns ids so the snapshot can be recorded. */
export async function exportRows(db: DB, f: Filters, maxRows: number) {
  const rows = await db
    .selectFrom("accounts")
    .selectAll()
    .select([
      OWNER<string>("name").as("owner_name"),
      OWNER<boolean>("is_ae").as("owner_is_ae"),
      NEXT_RENEWAL.as("next_renewal"),
      INTEGRATION_SHIPPED.as("integration_shipped"),
      LI_IMPRESSIONS_90D.as("li_impressions_90d"),
      ACTIVITY("web_last_visit").as("web_last_visit"),
      ACTIVITY("app_last_seen").as("app_last_seen"),
      ACTIVITY("last_high_intent_class").as("last_high_intent_class"),
      ACTIVITY("last_high_intent_at").as("last_high_intent_at"),
      ACTIVITY("trend").as("trend"),
    ])
    .where(where(f))
    .$if(f.sort === "why_now", (q) => q.orderBy(sql`${WHY_NOW_SCORE} desc nulls last`))
    .$if(f.sort === "top", (q) => q.orderBy(sql`${WHY_NOW_SCORE} desc nulls last`).orderBy(sql`${BEST_FIT_SIZE} desc`))
    .$if(f.sort === "renewal_soonest", (q) => q.orderBy(sql`${NEXT_RENEWAL} asc nulls last`))
    .$if(f.sort === "hire_newest", (q) => q.orderBy(sql`money_hire_start desc nulls last`).orderBy(sql`champion_start desc nulls last`))
    .$if(f.sort === "added_newest", (q) => q.orderBy("created_at", "desc"))
    .$if(f.sort === "audience", (q) => q.orderBy(sql`${AUDIENCE_RATIO} desc`))
    .$if(f.sort === "li_impressions", (q) => q.orderBy(sql`${LI_IMPRESSIONS_90D} desc`))
    .$if(f.sort === "store_newest", (q) => q.orderBy(sql`store_created_date desc nulls last`))
    .orderBy(sql`revenue_annual_usd desc nulls last`)
    .orderBy("id")
    .limit(maxRows + 1)
    .execute();
  const truncated = rows.length > maxRows;
  return { rows: rows.slice(0, maxRows), truncated };
}
