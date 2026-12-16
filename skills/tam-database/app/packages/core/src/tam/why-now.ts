import { LOST_REASON_LABEL, WINBACK_REASONS, type LostReason } from "./call-taxonomy";
import { competitors, toolNames } from "./company";
import { signupField } from "./hubspot";
import { integrationLabel, shippedMonth } from "./integrations";

// "Why now" tags: the reasons to reach out to an account today, from data the TAM already holds
// The same weights drive the why_now sort in query.ts (WHY_NOW_SCORE), so a
// row's tags always explain its rank. Keep the two in step.

export const WHY_NOW_WEIGHTS = {
  visit14: 3, //       on our website in the last 14 days
  visit30: 1, //       … or in the last 30
  high_intent: 3, //   viewed pricing / demo / comparison / sign-up in the last 30 days
  app: 2, //           used our app in the last 30 days
  surging: 1, //       Factors trend surging or new
  renewal: 3, //       competitor renewal (or loss anniversary) in the next 90 days
  integration_shipped: 3, // they asked for an integration we have since shipped (integrations.ts registry)
  lost: 1, //          a deal was lost to a named tool or to doing it by hand, or for a win-back reason (WINBACK_REASONS)
  evaluated: 1, //     compared us with another tool on a call (last 18 months)
  money_hire: 3, //    someone in a buyer title (company.json buyer_titles) started in the last 120 days (dated, GetLeads)
  champion: 3, //      a buying-team contact from one of our customers works here now
  breakout: 2, //      new store with a growth reason (store-signals.ts)
  new_store: 1, //     store found by the Store Leads feed in the last 30 days
  audience: 2, //      ecom store whose following dwarfs its sales estimate (AUDIENCE_TAG)
  competitor: 1, //    uses a competitor (rep-confirmed or scan)
  new_leader: 2, //    new leader in a buyer team (imported sig_new_leader flag, unexpired)
  raised: 2, //        raised in the last 12 months
  young_store: 1, //   store under 3 years old
  headcount: 1, //     headcount +20% in 12 months
  intl: 1, //          currency selector on the site
  signup: 3, //        someone there signed up for our product in the last 90 days (HubSpot sign-up form, signups.ts)
  store_growth: 2, //  established store: traffic jump, Shopify Plus upgrade, re-platform or trending (store-refresh.ts)
} as const;

export const SIGNUP_DAYS = 90;

export const RENEWAL_WINDOW_DAYS = 90;
export const MONEY_HIRE_DAYS = 120;
/** Audience-led store: 100K+ followers and 100K+ followers per $1M of estimated sales (query.ts AUDIENCE_RATIO). */
export const AUDIENCE_TAG = { followers: 100_000, ratio: 100_000 } as const;

export type WhyNowTone = "hot" | "warm" | "info";
/** `at` = when the underlying event happened (or, for a renewal, will happen), where there is a date. */
export interface WhyNowTag { key: keyof typeof WHY_NOW_WEIGHTS; label: string; tone: WhyNowTone; at?: Date }

export interface WhyNowRow {
  web_last_visit?: Date | string | null;
  last_high_intent_class?: string | null;
  last_high_intent_at?: Date | string | null;
  app_last_seen?: Date | string | null;
  trend?: string | null;
  next_renewal?: Date | string | null;
  crm_lost_to?: string | null;
  crm_lost_at?: Date | string | null;
  competitor_tech?: Record<string, string> | null;
  sig_new_leader?: boolean | null;
  signal_expires?: Record<string, string> | null;
  latest_funding_date?: Date | string | null;
  latest_funding_stage?: string | null;
  store_created_date?: Date | string | null;
  headcount_growth_12m?: string | number | null;
  crm_competitor_renewal?: Date | string | null;
  call_tool?: string | null;
  call_renewal?: Date | string | null;
  call_renewal_basis?: string | null;
  call_evaluating?: string[] | null;
  integration_shipped?: { slug: string; shipped_at: string }[] | null; // gaps now shipped (query.ts INTEGRATION_SHIPPED)
  lost_reason?: string | null;
  lost_reason_to?: string | null;
  lost_reason_at?: Date | string | null;
  lost_revisit?: Date | string | null;
  store_breakout?: string[] | null;
  tam_source?: string | null;
  created_at?: Date | string | null;
  money_hire_title?: string | null;
  money_hire_start?: Date | string | null;
  champion_name?: string | null;
  champion_from?: string | null;
  champion_start?: Date | string | null;
  call_last_at?: Date | string | null;
  tam_segment?: string | null;
  revenue_annual_usd?: string | number | null;
  instagram_followers?: string | number | null;
  social_followers_max?: string | number | null;
  has_currency_selector?: boolean | null;
  signup_at?: Date | string | null;
  app_score?: number | null;
  app_flag?: boolean | null;
  store_growth?: string[] | null;
}

const DAY = 86400000;
const toDate = (v: Date | string | null | undefined) => (v ? new Date(v) : undefined);
const ms = (v: Date | string | null | undefined) => (v ? new Date(v).getTime() : null);
const daysAgo = (v: Date | string | null | undefined, now: number) => {
  const t = ms(v);
  return t === null ? null : Math.floor((now - t) / DAY);
};
const ago = (d: number) => (d <= 0 ? "today" : d === 1 ? "yesterday" : d < 60 ? `${d}d ago` : `${Math.round(d / 30.4)} mo ago`);
const PAGE_LABEL: Record<string, string> = { pricing: "pricing", demo: "demo page", compare: "a comparison", compare_ad: "a comparison ad", ads_lp: "an ad landing page", signup: "sign-up" };

/** Display name for a competitor or alternative slug (clients/company.json), e.g. "rivalco" → "RivalCo". */
export function lostToLabel(slug: string | null | undefined): string {
  if (!slug) return "";
  if (slug === "manual") return "doing it by hand";
  const known = toolNames()[slug];
  if (known) return competitors().some((c) => c.key === slug) ? known : known.charAt(0).toLowerCase() + known.slice(1);
  return slug.replace(/_/g, " ").replace(/(^|\s)\S/g, (c) => c.toUpperCase());
}

/** True for a non-vendor option (doing it by hand, in-house, an agency): company.json alternatives. */
export function isAlternative(t: string | null | undefined): boolean {
  return !!t && t in toolNames() && !competitors().some((c) => c.key === t);
}

const software = (t: string | null | undefined) => (t && !isAlternative(t) ? t : null);

/** A lost deal's real lost-to value when it's a competitor we track (call-intel.ts lost-deal read). */
export const realLostTo = (r: { lost_reason_to?: string | null }) => (r.lost_reason_to && competitors().some((c) => c.key === r.lost_reason_to) ? r.lost_reason_to : null);

/** The competitor we know they run: the real lost-to on their latest lost deal (calls + rep notes), else the rep's
 * competitor field on it, else the one named on a call (query.ts SOFTWARE_TOOL). */
export function knownTool(r: { crm_lost_to?: string | null; call_tool?: string | null; lost_reason_to?: string | null }): string | null {
  return realLostTo(r) ?? software(r.crm_lost_to) ?? software(r.call_tool);
}

type RenewalRow = { crm_lost_to?: string | null; crm_lost_at?: Date | string | null; crm_competitor_renewal?: Date | string | null; call_tool?: string | null; call_renewal?: Date | string | null; call_renewal_basis?: string | null; lost_reason_to?: string | null; lost_reason_at?: Date | string | null };

/** TS twin of query.ts NEXT_RENEWAL, for pages that load one account. `estimated` = an anniversary, not a date they gave. */
export function nextRenewalInfo(r: RenewalRow, now = Date.now()): { date: Date; estimated: boolean } | null {
  if (!knownTool(r)) return null;
  const today = new Date(new Date(now).toISOString().slice(0, 10) + "T00:00:00Z");
  const d = (v: Date | string | null | undefined) => (v ? new Date(v) : null);
  const rep = d(r.crm_competitor_renewal);
  const stated = r.call_renewal_basis === "stated" ? d(r.call_renewal) : null;
  if (rep && rep >= today) return { date: rep, estimated: false };
  if (stated && stated >= today) return { date: stated, estimated: false };
  const anchor = rep ?? stated ?? (software(r.crm_lost_to) ? d(r.crm_lost_at) : null) ?? (realLostTo(r) ? d(r.lost_reason_at) : null) ?? d(r.call_renewal);
  if (!anchor) return null;
  const next = new Date(anchor);
  next.setUTCFullYear(today.getUTCFullYear());
  if (next <= today) next.setUTCFullYear(today.getUTCFullYear() + 1);
  return { date: next, estimated: !rep && !stated };
}

export function nextRenewal(r: RenewalRow, now = Date.now()): Date | null {
  return nextRenewalInfo(r, now)?.date ?? null;
}

/** The account's why-now tags, strongest first. */
export function whyNow(r: WhyNowRow, now = Date.now()): WhyNowTag[] {
  const tags: WhyNowTag[] = [];
  const visit = daysAgo(r.web_last_visit, now);
  if (visit !== null && visit <= 14) tags.push({ key: "visit14", label: `On our site ${ago(visit)}`, tone: "hot", at: toDate(r.web_last_visit) });
  else if (visit !== null && visit <= 30) tags.push({ key: "visit30", label: `On our site ${ago(visit)}`, tone: "warm", at: toDate(r.web_last_visit) });
  const hi = daysAgo(r.last_high_intent_at, now);
  if (hi !== null && hi <= 30 && r.last_high_intent_class) tags.push({ key: "high_intent", label: `Viewed ${PAGE_LABEL[r.last_high_intent_class] ?? r.last_high_intent_class}`, tone: "hot", at: toDate(r.last_high_intent_at) });
  const app = daysAgo(r.app_last_seen, now);
  if (app !== null && app <= 30) tags.push({ key: "app", label: `Used our app ${ago(app)}`, tone: "hot", at: toDate(r.app_last_seen) });
  if (r.trend === "surging" || r.trend === "new") tags.push({ key: "surging", label: r.trend === "new" ? "New visitor" : "Visits surging", tone: "warm" });
  const signup = daysAgo(r.signup_at, now);
  if (signup !== null && signup <= SIGNUP_DAYS) {
    const found = r.app_score ? ` · ${signupField("score").label}: ${r.app_score}` : r.app_flag ? ` · ${signupField("flag").label}` : "";
    tags.push({ key: "signup", label: `Signed up ${ago(signup)}${found}`, tone: "hot", at: toDate(r.signup_at) });
  }
  if (r.store_growth?.length) tags.push({ key: "store_growth", label: r.store_growth.slice(0, 2).join(" · "), tone: "hot" });
  const hire = daysAgo(r.money_hire_start, now);
  if (hire !== null && hire <= MONEY_HIRE_DAYS && r.money_hire_title) tags.push({ key: "money_hire", label: `New ${shortTitle(r.money_hire_title)} · started ${monthLabel(r.money_hire_start!)}`, tone: "hot", at: toDate(r.money_hire_start) });
  if (r.champion_name) tags.push({ key: "champion", label: `${r.champion_name} (ex-${r.champion_from ?? "customer"}) works here`, tone: "hot", at: toDate(r.champion_start) });
  const renewal = ms(r.next_renewal);
  const tool = knownTool(r);
  if (renewal !== null && tool) {
    const inDays = Math.ceil((renewal - now) / DAY);
    const est = !(r.crm_competitor_renewal || r.call_renewal_basis === "stated");
    if (inDays >= 0 && inDays <= RENEWAL_WINDOW_DAYS) tags.push({ key: "renewal", label: `${lostToLabel(tool)} renewal in ${est ? "~" : ""}${inDays}d`, tone: "hot", at: new Date(renewal) });
  }
  const shipped = [...(r.integration_shipped ?? [])].sort((a, b) => b.shipped_at.localeCompare(a.shipped_at));
  if (shipped.length) {
    const s = shipped[0];
    const more = shipped.length > 1 ? ` (+${shipped.length - 1} more)` : "";
    tags.push({ key: "integration_shipped", label: `Asked for ${integrationLabel(s.slug)}, shipped ${shippedMonth(s.shipped_at)}${more}`, tone: "hot", at: new Date(`${s.shipped_at.slice(0, 10)}T12:00:00Z`) });
  }
  const followers = Math.max(Number(r.instagram_followers ?? 0), Number(r.social_followers_max ?? 0));
  const salesM = Math.max(Number(r.revenue_annual_usd ?? 0) / 1e6, 0.1);
  if (r.tam_segment === "ecommerce" && followers >= AUDIENCE_TAG.followers && followers / salesM >= AUDIENCE_TAG.ratio) {
    tags.push({ key: "audience", label: `${compact(followers)} followers on ~$${salesM >= 1 ? `${salesM.toFixed(1)}M` : `${Math.round(salesM * 1000)}K`} est. sales`, tone: "hot" });
  }
  // A breakout that only repeats the follower count isn't shown twice.
  const breakout = (r.store_breakout ?? []).filter((b) => !(tags.some((t) => t.key === "audience") && /followers$/.test(b)));
  if (breakout.length) tags.push({ key: "breakout", label: breakout.slice(0, 2).join(" · "), tone: "hot" });
  const added = daysAgo(r.created_at, now);
  if (r.tam_source === "Store Leads new store" && added !== null && added <= 30) tags.push({ key: "new_store", label: `New store found ${ago(added)}`, tone: "warm", at: toDate(r.created_at) });
  const lost = daysAgo(r.crm_lost_at, now);
  // The real lost-to (calls + rep notes) beats the rep's competitor field; a win-back reason without a tool still counts.
  const lostTo = realLostTo(r) ?? r.crm_lost_to ?? null;
  const winback = !!r.lost_reason && WINBACK_REASONS.includes(r.lost_reason as LostReason);
  if (lostTo || winback) {
    const since = daysAgo(r.lost_reason_at ?? r.crm_lost_at, now);
    const revisit = ms(r.lost_revisit);
    const due = revisit !== null && revisit <= now + 30 * DAY && revisit >= now - 90 * DAY ? " · revisit now" : "";
    const what = lostTo ? `Lost to ${lostToLabel(lostTo)}` : `Lost: ${LOST_REASON_LABEL[r.lost_reason as LostReason].toLowerCase()}`;
    tags.push({ key: "lost", label: `${what}${since !== null ? ` · ${ago(since)}` : ""}${due}`, tone: "warm", at: due ? toDate(r.lost_revisit) : toDate(r.lost_reason_at ?? r.crm_lost_at) });
  }
  if (r.call_evaluating?.length) tags.push({ key: "evaluated", label: `Compared us with ${r.call_evaluating.slice(0, 2).map(lostToLabel).join(", ")}`, tone: "warm", at: toDate(r.call_last_at) });
  if (!lostTo && r.call_tool && !r.call_evaluating?.includes(r.call_tool)) tags.push({ key: "competitor", label: `On ${lostToLabel(r.call_tool)} (said on a call)`, tone: "info" });
  const tech = Object.entries(r.competitor_tech ?? {}).filter(([c, v]) => (v === "confirmed" || v === "likely") && c !== r.crm_lost_to && c !== lostTo && c !== r.call_tool);
  if (tech.length) tags.push({ key: "competitor", label: `Uses ${tech.map(([c]) => lostToLabel(c)).join(", ")}`, tone: "info" });
  const exp = ms(r.signal_expires?.sig_new_leader);
  if (r.sig_new_leader && (exp === null || exp > now) && !(hire !== null && hire <= MONEY_HIRE_DAYS)) tags.push({ key: "new_leader", label: "New leader", tone: "hot" });
  const raised = daysAgo(r.latest_funding_date, now);
  if (raised !== null && raised <= 365) tags.push({ key: "raised", label: `Raised${r.latest_funding_stage ? ` ${r.latest_funding_stage}` : ""} · ${ago(raised)}`, tone: "warm", at: toDate(r.latest_funding_date) });
  const store = daysAgo(r.store_created_date, now);
  if (store !== null && store <= 1096) tags.push({ key: "young_store", label: `Store ${store < 365 ? "under 1 yr" : `${Math.floor(store / 365)} yr`} old`, tone: "info" });
  const growth = r.headcount_growth_12m === null || r.headcount_growth_12m === undefined ? null : Number(r.headcount_growth_12m);
  if (growth !== null && growth >= 0.2) tags.push({ key: "headcount", label: `Headcount +${Math.round(growth * 100)}%`, tone: "info" });
  if (r.has_currency_selector) tags.push({ key: "intl", label: "Sells internationally", tone: "info" });
  return tags.sort((a, b) => WHY_NOW_WEIGHTS[b.key] - WHY_NOW_WEIGHTS[a.key]);
}

function compact(n: number): string {
  return n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : `${Math.round(n / 1e3)}K`;
}

function shortTitle(t: string): string {
  return t.replace(/^(the\s+)/i, "").slice(0, 40);
}

function monthLabel(v: Date | string): string {
  return new Date(v).toLocaleString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
}

/** One plain sentence for a sequence's personalization column. */
export function whyNowLine(tags: WhyNowTag[]): string {
  return tags.slice(0, 3).map((t) => t.label).join("; ");
}
