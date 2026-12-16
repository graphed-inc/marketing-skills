import { LOST_REASON_LABEL, PAIN_LABEL, type LostReason, type PainTag } from "./call-taxonomy";
import { matchBuyerTitle, inBuyerFunction } from "./buyer-titles";
import { companyCategory, companyName } from "./company";
import { MONEY_HIRE_DAYS, isAlternative, knownTool, lostToLabel, nextRenewalInfo, realLostTo, whyNow, type WhyNowRow, type WhyNowTag } from "./why-now";

// Pre-call brief for the account page. Pure and deterministic: no model calls, no database reads.
// It only rearranges what the account row, its why-now tags and its contacts already say. Product words (our name,
// what the buyer is solving) come from clients/company.json.

export interface BriefAccount extends WhyNowRow {
  name?: string | null;
  domain?: string | null;
  ecom_subsegment?: string | null;
  revenue_range?: string | null;
  platform?: string | null;
  hq_city?: string | null;
  hq_state?: string | null;
  hq_country?: string | null;
  store_created_date?: Date | string | null;
  lost_reason_detail?: string | null;
  lost_revisit_when?: string | null;
  call_pain_tags?: string[] | null;
  call_pains?: string[] | null;
  call_quote?: string | null;
  money_hire_name?: string | null;
  champion_title?: string | null;
  signup_email?: string | null;
  /** Model-written opener (openers.ts), used instead of the rules while fresh. */
  opener_text?: string | null;
  opener_at?: Date | string | null;
}

export interface BriefContactInput {
  full_name: string | null;
  title: string | null;
  work_email?: string | null;
  linkedin_url?: string | null;
  role_bucket?: string | null;
}

export interface BriefContact {
  name: string;
  title: string | null;
  email: string | null;
  linkedin: string | null;
  /** Why this person is listed, e.g. "New in the role since Oct 2026". */
  why: string | null;
  /** The opening line addressed to this person ("Hi Sam, ..."), ready to paste into LinkedIn or an email. */
  opener?: string | null;
}

export interface BriefExtras {
  contacts?: BriefContactInput[];
  /** Pass the page's tags to avoid computing them twice; otherwise they are derived from the account. */
  tags?: WhyNowTag[];
  now?: number;
}

export interface Brief {
  summary: string;
  lines: { label: string; text: string }[];
  opener: string | null;
  contacts: BriefContact[];
}

/** Section labels in render order. `lines` uses the first six; contacts and the opener render under their own headings. */
export const BRIEF_SECTIONS = ["Who they are", "What they use today", "History with us", "What hurts", "What changed", "Who to talk to", "Opening line"] as const;

const DAY = 86400000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const toDate = (v: Date | string | null | undefined) => (v ? new Date(v) : null);
const month = (d: Date) => `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
const full = (d: Date) => `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

function money(n: number): string {
  if (n >= 1e9) return `$${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M`;
  if (n >= 1e3) return `$${Math.round(n / 1e3)}K`;
  return `$${Math.round(n)}`;
}

const trim = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const firstName = (n: string | null | undefined) => (n ? n.trim().split(/\s+/)[0] : null);
const upperFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** The rep's competitor field when it names a vendor (not doing it by hand / in-house / an agency). */
const vendor = (t: string | null | undefined) => (t && !isAlternative(t) ? t : null);

function whoLine(a: BriefAccount, now: number): string | null {
  const parts: string[] = [];
  const seg = a.tam_segment === "ecommerce" ? "E-commerce" : a.tam_segment === "saas" ? "SaaS" : null;
  if (seg) parts.push(a.ecom_subsegment && a.tam_segment === "ecommerce" ? `${seg} (${a.ecom_subsegment})` : seg);
  if (a.platform) parts.push(`on ${a.platform}`);
  const rev = Number(a.revenue_annual_usd ?? 0);
  if (rev > 0) parts.push(`about ${money(rev)} a year`);
  else if (a.revenue_range) parts.push(`revenue band ${a.revenue_range}`);
  const place = [a.hq_city, a.hq_state ?? a.hq_country].filter(Boolean).join(", ");
  if (place) parts.push(`based in ${place}`);
  const opened = toDate(a.store_created_date);
  if (opened) {
    const yrs = (now - opened.getTime()) / (365.25 * DAY);
    parts.push(yrs < 1 ? "store opened in the last year" : `store opened ${opened.getUTCFullYear()} (${Math.floor(yrs)} yr)`);
  }
  return parts.length ? parts.join(", ") : null;
}

function toolLine(a: BriefAccount, now: number): string | null {
  const tool = knownTool(a);
  const out: string[] = [];
  if (tool) {
    const src = realLostTo(a) ? "from the lost deal" : a.crm_lost_to && a.crm_lost_to === tool ? "from the lost deal in HubSpot" : "said on a call";
    out.push(`${lostToLabel(tool)} (${src}).`);
    const ren = nextRenewalInfo(a, now);
    if (ren) {
      out.push(ren.estimated
        ? `Renewal around ${month(ren.date)}. This is an estimate from when the deal closed, not a date they gave us.`
        : `Renewal ${full(ren.date)}, a date they gave us.`);
    }
  } else {
    const alt = [a.lost_reason_to, a.crm_lost_to].find((t) => isAlternative(t) || t === "manual");
    if (alt) out.push(`${upperFirst(lostToLabel(alt))} (from the lost deal).`);
  }
  const detected = Object.entries(a.competitor_tech ?? {}).filter(([c, v]) => (v === "confirmed" || v === "likely") && c !== tool);
  if (detected.length) out.push(`Site scan: ${detected.map(([c, v]) => `${lostToLabel(c)} (${v})`).join(", ")}.`);
  return out.length ? out.join(" ") : null;
}

function historyLine(a: BriefAccount): string | null {
  const reason = a.lost_reason ? LOST_REASON_LABEL[a.lost_reason as LostReason] : null;
  const at = toDate(a.lost_reason_at ?? a.crm_lost_at);
  if (!reason && !at && !a.crm_lost_to) return null;
  const out: string[] = [];
  const to = realLostTo(a) ?? vendor(a.crm_lost_to);
  out.push(`Deal lost${at ? ` in ${month(at)}` : ""}${reason ? `: ${reason.toLowerCase()}` : ""}${to ? ` (to ${lostToLabel(to)})` : ""}.`);
  if (a.lost_reason_detail) out.push(trim(a.lost_reason_detail.replace(/\s+/g, " ").trim(), 220).replace(/([^.!?…])$/, "$1."));
  const revisit = toDate(a.lost_revisit);
  if (revisit || a.lost_revisit_when) out.push(`Revisit: ${a.lost_revisit_when ?? ""}${revisit ? `${a.lost_revisit_when ? " " : ""}(${full(revisit)})` : ""}.`.replace("Revisit:  ", "Revisit: "));
  return out.join(" ");
}

function painLine(a: BriefAccount): string | null {
  const tags = (a.call_pain_tags ?? []).map((t) => PAIN_LABEL[t as PainTag] ?? t);
  const out: string[] = [];
  if (tags.length) out.push(tags.join(", ") + ".");
  const pains = (a.call_pains ?? []).filter(Boolean).slice(0, 3);
  if (pains.length) out.push(pains.map((p) => trim(p.trim(), 160)).join(" · "));
  if (a.call_quote) out.push(`In their words: “${trim(a.call_quote.trim(), 200)}”`);
  return out.length ? out.join(" ") : null;
}

function changedLine(tags: WhyNowTag[], now: number): string | null {
  // Dated events that have happened; a future date (an upcoming renewal) is not "what changed".
  const dated = tags.filter((t) => t.at && t.at.getTime() <= now).sort((x, y) => y.at!.getTime() - x.at!.getTime());
  if (!dated.length) return null;
  return dated.map((t) => `${t.label} (${full(t.at!)})`).join("; ");
}


export function rankContacts(a: BriefAccount, input: BriefContactInput[], now: number): BriefContact[] {
  const out: { c: BriefContact; rank: number }[] = [];
  const seen = new Map<string, number>();
  const key = (n: string) => n.toLowerCase().replace(/\s+/g, " ").trim();
  const add = (c: BriefContact, rank: number) => {
    const k = key(c.name);
    const i = seen.get(k);
    if (i !== undefined) {
      const prev = out[i];
      prev.c.email ??= c.email;
      prev.c.linkedin ??= c.linkedin;
      prev.c.title ??= c.title;
      if (rank < prev.rank) { prev.rank = rank; prev.c.why = c.why ?? prev.c.why; }
      return;
    }
    seen.set(k, out.length);
    out.push({ c, rank });
  };
  const hire = toDate(a.money_hire_start);
  if (a.money_hire_name && hire && now - hire.getTime() <= MONEY_HIRE_DAYS * DAY) {
    add({ name: a.money_hire_name, title: a.money_hire_title ?? null, email: null, linkedin: null, why: `New in the role since ${month(hire)}` }, 0);
  }
  if (a.champion_name) {
    add({ name: a.champion_name, title: a.champion_title ?? null, email: null, linkedin: null, why: `Used ${companyName()} at ${a.champion_from ?? "a customer"}, now works here` }, 1);
  }
  // Under $10M the founder usually buys; elsewhere founders come after the buyer titles (company.json buyer_titles).
  const small = a.revenue_annual_usd !== null && a.revenue_annual_usd !== undefined && Number(a.revenue_annual_usd) < 10_000_000;
  const signedUp = toDate(a.signup_at);
  for (const p of input) {
    if (!p.full_name) continue;
    const t = p.title ?? "";
    const rank = p.role_bucket === "signup" ? 1.5 : matchBuyerTitle(t) ? 2 : p.role_bucket === "founder" && small ? 2.5 : inBuyerFunction(t) ? 3 : 4;
    const why = p.role_bucket === "signup" ? `Signed up for ${companyName()}${signedUp && p.work_email && p.work_email === a.signup_email ? ` in ${month(signedUp)}` : ""}` : null;
    add({ name: p.full_name, title: p.title ?? null, email: p.work_email ?? null, linkedin: p.linkedin_url ?? null, why }, rank);
  }
  return out.map((o, i) => ({ ...o, i })).sort((x, y) => x.rank - y.rank || x.i - y.i).slice(0, 6).map((o) => o.c);
}

function revisitLines(): Partial<Record<LostReason, string>> {
  return {
    price: "Last time budget was the sticking point. Has anything changed on that side?",
    timing: "Last time the timing wasn't right. Is this back on the list?",
    integration_missing: "Last time a missing integration was the blocker. Worth checking whether the one you needed is covered now.",
    feature_gap: "Last time we were missing something you needed. Worth another look at whether that still holds.",
    too_early: "Last time it was early for you. As you've grown, has that changed?",
    in_house: "Last time you kept it in-house. How is that holding up as you've grown?",
    agency_or_firm: "Last time an agency or outside firm handled it. How is that working out?",
    trust_references: "Last time you wanted more proof first. Happy to share how similar companies run it.",
    internal_change: "Last time a change on your side got in the way. Has it settled?",
  };
}

function revisitOpener(a: BriefAccount, now: number): string | null {
  const revisit = toDate(a.lost_revisit);
  if (!revisit) return null;
  const t = revisit.getTime();
  if (!(t <= now + 30 * DAY && t >= now - 90 * DAY)) return null;
  const lead = a.lost_revisit_when ? `When we last spoke, the plan was to check back ${lowerFirst(a.lost_revisit_when.trim())}. ` : "";
  const reason = a.lost_reason as LostReason | null;
  const tool = realLostTo(a) ?? vendor(a.crm_lost_to);
  const body = reason === "chose_competitor" || reason === "renewed_incumbent"
    ? `Last time you went with ${tool ? lostToLabel(tool) : "another tool"}. How is it going? Happy to be a second opinion.`
    : (reason && revisitLines()[reason]) ?? `It's been a while since we last spoke. Is ${companyCategory()} still on your plate?`;
  return lead + body;
}

function visitOpener(a: BriefAccount, tags: WhyNowTag[]): string | null {
  const visited = tags.some((t) => t.key === "visit14" || t.key === "visit30" || t.key === "high_intent");
  if (!visited) return null;
  const cat = companyCategory();
  const cls = tags.some((t) => t.key === "high_intent") ? a.last_high_intent_class : null;
  if (cls === "pricing") return `Teams usually start comparing costs when ${cat} is eating more time or money than expected. Is that where you are?`;
  if (cls === "compare" || cls === "compare_ad") return `If you're comparing options for ${cat}, I can give you a straight side-by-side, including where we might not be the best fit.`;
  if (cls === "demo") return `Is taking ${cat} off your team's plate something you want to sort out this quarter?`;
  if (cls === "signup") return "If you're getting set up, I can show you how teams like yours run it.";
  return `${upperFirst(cat)} tends to get harder as you grow. Is it something your team wants to fix this quarter?`;
}

function opener(a: BriefAccount, tags: WhyNowTag[], now: number, personal = true): string | null {
  const ren = nextRenewalInfo(a, now);
  const tool = knownTool(a);
  const days = ren ? Math.ceil((ren.date.getTime() - now) / DAY) : null;
  const cat = companyCategory();
  // 1. A renewal date they gave us is coming up.
  if (ren && tool && !ren.estimated && days! <= 120) {
    return `From our notes, your ${lostToLabel(tool)} renewal is around ${month(ren.date)}. Is it worth a short look at the alternatives before it renews?`;
  }
  // 2. A lost deal whose revisit date is due.
  const rv = revisitOpener(a, now);
  if (rv) return rv;
  // 3. A named pain, in their own words.
  if (a.call_quote && ((a.call_pain_tags?.length ?? 0) > 0 || (a.call_pains?.length ?? 0) > 0)) {
    return `When we spoke, you said “${trim(a.call_quote.trim().replace(/[.\s]+$/, ""), 160)}”. Is that still the biggest headache?`;
  }
  // 4. A new hire in a buyer title, or a champion who moved here.
  const hire = toDate(a.money_hire_start);
  const hireNew = !!a.money_hire_title && !!hire && now - hire.getTime() <= MONEY_HIRE_DAYS * DAY;
  if (hireNew && personal) {
    const f = firstName(a.money_hire_name);
    return `${f ? `Hi ${f}, congrats` : "Congrats"} on the new ${a.money_hire_title!.replace(/^the\s+/i, "")} role. New leaders often inherit ${cat} as is on day one. Want a quick read on where you stand?`;
  }
  if (a.champion_name && personal) {
    const f = firstName(a.champion_name);
    return `Hi ${f}, you used ${companyName()} at ${a.champion_from ?? "your last company"}. Would it help to see how it could work for ${a.name ?? a.domain ?? "your team"}?`;
  }
  if (hireNew || tags.some((t) => t.key === "new_leader")) {
    return `Congrats on the new leadership hire. New leaders often inherit ${cat} as is on day one. Want a quick read on where you stand?`;
  }
  // 5. A recent site visit (pricing and comparison pages first, in the wording).
  const vis = visitOpener(a, tags);
  if (vis) return vis;
  // An estimated renewal is a question, never a fact.
  if (ren && tool && ren.estimated && days! <= 90) {
    return `Does your ${lostToLabel(tool)} agreement come up for renewal around ${month(ren.date)}? If so, it's a good time to compare options before it renews.`;
  }
  // 6. Growth signals.
  const breakout = a.store_breakout ?? [];
  if (breakout.some((b) => /plus/i.test(b))) return `Moving up a Shopify plan usually means more volume and more channels to run. Is ${cat} keeping up?`;
  if (tags.some((t) => t.key === "audience")) return "A big following is a head start most brands never fully turn into sales. Is that on your list this quarter?";
  if (breakout.length) return `Fast-growing companies often outgrow how they handle ${cat} before anyone notices. Is that on your list this quarter?`;
  return null;
}

/** "Hi Sam, " + the line, unless it already greets someone. */
export function greet(text: string | null, name: string | null | undefined): string | null {
  if (!text) return null;
  const f = firstName(name);
  if (!f || /^hi\b/i.test(text)) return text;
  const keepCase = /^I\b/.test(text) || /^[A-Z]{2}/.test(text);
  return `Hi ${f}, ${keepCase ? text : lowerFirst(text)}`;
}

/** Model-written lines are used for this long, then the rules take over until the line is rewritten. */
export const OPENER_FRESH_DAYS = 45;

export function buildBrief(account: BriefAccount, extras: BriefExtras = {}): Brief {
  const now = extras.now ?? Date.now();
  const a: BriefAccount = { ...account, next_renewal: account.next_renewal ?? nextRenewalInfo(account, now)?.date ?? null };
  const tags = extras.tags ?? whyNow(a, now);
  const lines: Brief["lines"] = [];
  const push = (label: (typeof BRIEF_SECTIONS)[number], text: string | null) => { if (text) lines.push({ label, text }); };
  const who = whoLine(a, now);
  push("Who they are", who);
  push("What they use today", toolLine(a, now));
  push("History with us", historyLine(a));
  push("What hurts", painLine(a));
  push("What changed", changedLine(tags, now));
  const contacts = rankContacts(a, extras.contacts ?? [], now);

  const top = tags.find((t) => t.tone === "hot") ?? tags[0];
  const summary = `${a.name ?? a.domain ?? "This account"}${who ? `: ${who}` : ""}.${top ? ` Why now: ${top.label}.` : ""}`;
  // The main opener may greet one person (a new hire in a buyer title, a former customer champion). Everyone else gets the
  // version without that personal line, greeted by their own first name.
  const stored = a.opener_text && a.opener_at && now - new Date(a.opener_at).getTime() <= OPENER_FRESH_DAYS * DAY ? a.opener_text : null;
  const main = stored ?? opener(a, tags, now);
  const general = stored ?? opener(a, tags, now, false);
  const addressee = main !== general ? (a.money_hire_name && main?.includes(firstName(a.money_hire_name) ?? "\u0000") ? a.money_hire_name : a.champion_name) : null;
  const same = (x: string, y: string | null | undefined) => !!y && x.toLowerCase().replace(/\s+/g, " ").trim() === y.toLowerCase().replace(/\s+/g, " ").trim();
  for (const c of contacts) c.opener = addressee && same(c.name, addressee) ? main : greet(general, c.name);
  return { summary, lines, opener: main, contacts };
}
