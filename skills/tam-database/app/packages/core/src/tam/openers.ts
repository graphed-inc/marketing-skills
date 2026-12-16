import type { Kysely } from "kysely";
import type { Graphed } from "@graphed-inc/sdk";
import { z } from "zod";

import type { Database } from "../db/types";
import { company, companyFacts, competitors, pageTopicFor, painPoints, sitePath } from "./company";
import { buildBrief, OPENER_FRESH_DAYS, type BriefAccount } from "./brief";
import { getAccountDetail, searchAccounts } from "./query";
import { topFilters } from "./priority";
import { nextRenewal, whyNow, type WhyNowRow, type WhyNowTag } from "./why-now";

// Model-written opening lines for the accounts reps work first. The rule-based opener in brief.ts stays the fallback
// for every other account.
//
// Match the line to how much we know.
//   engaged: they keep coming back and we know their business → assume something is stopping them from booking and offer
//            concrete help for a business like theirs (the topic they've been reading about, never how we know).
//   signal:  we know a little → lead with the single strongest signal or sub-segment fact.
// Either way: very short, and built on what the TAM knows that a generic vendor doesn't (that's the point of it).
// Every company fact (what we sell, approved claims, offers, extra rules) comes from clients/company.json.

const MODEL = "anthropic/claude-opus-5.5";
export const OPENER_MAX_CHARS = 280; // with "Hi Firstname, " it still fits LinkedIn's 300-character connection note for most names
const RUN_CAP_USD = 3;

export type OpenerTier = "engaged" | "signal";

export interface OpenerFacts {
  tier: OpenerTier;
  business: string[];
  signals: string[];
  research: string[];
  depth: { activeDays30: number; sessions90: number; businessFacts: number };
}

const fmtMoney = (n: number) => (n >= 1e9 ? `$${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `$${Math.round(n / 1e6)}M` : `$${Math.round(n / 1e3)}K`);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const mon = (d: Date) => `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;

/** Page path → what they were reading about, in plain words (topics in company.json). Never shown to the prospect as "you visited". */
function pageTopic(path: string): string | null {
  const p = path.replace(/^https?:\/\/[^/]+/, "").replace(/[?#].*$/, "");
  if (!p || p === "/") return null;
  const topic = pageTopicFor(path);
  if (topic) return topic;
  const lower = p.toLowerCase();
  if (sitePath("demo")?.test(lower)) return "booking a demo";
  if (sitePath("signup")?.test(lower)) return "signing up";
  return null;
}

type Detail = NonNullable<Awaited<ReturnType<typeof getAccountDetail>>>;

export function openerFacts(detail: Detail, now = Date.now()): OpenerFacts {
  const { account: a, activity, contacts } = detail;
  const act = activity?.quality === "ok" ? activity : null;
  const input = { ...a, ...(act ?? {}), next_renewal: nextRenewal(a, now) } as WhyNowRow;
  const tags = whyNow(input, now);
  const brief = buildBrief({ ...(input as BriefAccount), opener_text: null }, { contacts, tags, now });

  const business: string[] = [];
  const seg = a.tam_segment === "ecommerce" ? "E-commerce brand" : a.tam_segment === "saas" ? "SaaS company" : null;
  if (seg) business.push(`${seg}${a.ecom_subsegment && a.tam_segment === "ecommerce" ? ` in ${a.ecom_subsegment}` : ""}`);
  if (a.platform) business.push(`Store platform: ${a.platform}`);
  const rev = Number(a.revenue_annual_usd ?? 0);
  if (rev > 0) business.push(`${a.tam_segment === "ecommerce" ? "Estimated online sales" : "Estimated revenue"}: about ${fmtMoney(rev)} a year`);
  else if (a.revenue_range) business.push(`Revenue band: ${a.revenue_range}`);
  if (a.employee_range) business.push(`Employees: ${a.employee_range}`);
  const place = [a.hq_city, a.hq_state, a.hq_country].filter(Boolean).join(", ");
  if (place) business.push(`HQ: ${place}`);
  if (a.store_created_date) business.push(`Store opened ${mon(new Date(a.store_created_date))}`);
  if (a.instagram_followers && Number(a.instagram_followers) >= 10_000) business.push(`Instagram: about ${Math.round(Number(a.instagram_followers) / 1000)}K followers`);
  if (a.has_currency_selector) business.push("Their store sells in multiple currencies");
  if (a.latest_funding_stage && a.latest_funding_date) business.push(`Raised ${a.latest_funding_stage}${a.total_funding_usd ? ` (total ${fmtMoney(Number(a.total_funding_usd))})` : ""} in ${mon(new Date(a.latest_funding_date))}`);
  for (const l of brief.lines) if (l.label !== "Who they are" && l.label !== "What changed") business.push(`${l.label}: ${l.text}`);
  const titles = [...new Set(contacts.map((c) => c.title).filter((t): t is string => !!t))].slice(0, 5);
  if (titles.length) business.push(`People we can reach: ${titles.join("; ")}`);

  // Signals the TAM has that a generic vendor wouldn't, strongest first. Website/app tags are research, not signals.
  const WEB = new Set<WhyNowTag["key"]>(["visit14", "visit30", "high_intent", "app", "surging"]);
  const signals = tags.filter((t) => !WEB.has(t.key)).map((t) => `${t.label}${t.at ? ` (${mon(t.at)})` : ""}`);

  const research: string[] = [];
  if (act) {
    const pages = Object.entries((act.pages_30d ?? {}) as Record<string, number>).sort((x, y) => y[1] - x[1]);
    const topics = [...new Set([act.top_page_30d, ...pages.map(([p]) => p)].filter((p): p is string => !!p).map(pageTopic).filter((t): t is string => !!t))].slice(0, 4);
    if (topics.length) research.push(`Topics they've been reading about: ${topics.join("; ")}`);
    if (act.last_high_intent_class) research.push(`Furthest step: ${({ pricing: "looked at pricing", compare: "compared tools", compare_ad: "compared tools", demo: "started toward a demo", signup: "looked at signing up", ads_lp: "read a product page" } as Record<string, string>)[act.last_high_intent_class] ?? act.last_high_intent_class}`);
    if ((act.app_sessions_30d ?? 0) > 0) research.push("Someone there has logged into our product recently");
  }

  const activeDays30 = act?.web_active_days_30d ?? 0;
  const sessions90 = act?.web_sessions_90d ?? 0;
  const businessFacts = business.length + signals.length;
  // Engaged = several visits and enough known about their business to say something specific.
  const engaged = (activeDays30 >= 2 || sessions90 >= 3 || (act?.app_sessions_30d ?? 0) >= 2) && businessFacts >= 4;
  return { tier: engaged ? "engaged" : "signal", business, signals, research, depth: { activeDays30, sessions90, businessFacts } };
}

const bullets = (xs: string[] | undefined, none: string) => (xs?.length ? xs.map((x) => `- ${x}`).join("\n") : `- ${none}`);

/** The system prompt, built from clients/company.json so every claim and offer is the company's own. */
export function openerSystemPrompt(): string {
  const c = company();
  const pains = painPoints();
  const comps = competitors().map((x) => x.name);
  return `You write the opening message a ${c.name} sales rep sends a prospect as a LinkedIn connection note or the first lines of a cold email.

About ${c.name}:
${companyFacts()}

Shape (two or three short sentences, ${OPENER_MAX_CHARS} characters at most):
1. The pain or compelling event, specific to THIS company, stated plainly.
2. A clear pitch: the one or two approved claims below that answer that exact pain, nothing else. An offer can carry the pitch.
3. Ask if there's interest, in a few words ("Worth a look?", "Interested?", "Open to it?"). Vary the wording.
Don't ask about their current process ("How do you handle...?", "Who manages...?") and don't offer lists or checklists.

Pick the pain/event from the facts, best first:
  1. a dated signal (a new leader and their title, funding, headcount growth, a renewal, a lost-deal reason, a pain they named on a call),
  2. how they sell and grow: their segment and sub-segment, size, platform, a big social audience, a young fast-growing business,
     selling in several countries,
  3. a pain that companies like theirs commonly have, hedged ("teams your size usually...").
${pains.length ? `Pains ${c.name} solves, in the buyer's words:\n${bullets(pains.map((p) => p.text), "(none listed)")}\n` : ""}
Approved ${c.name} claims (use only these, in your own words):
${bullets(c.value_props, "(none: pitch only what the facts support, without claims)")}
Approved offers:
${bullets(c.offers, "(none: just ask if there's interest)")}

Hard rules:
- Plain, direct, confident. A sharp rep, not a marketer. Speak to them ("you", "your team"); never use the company name or a greeting.
- It must read right to anyone on their team who owns this problem (the app adds "Hi Firstname,").
- Never invent facts, numbers or customer results. Hedge inferences ("likely", "probably").
- NEVER mention or hint at their website visits, pages they read, our ads, our app, tracking, or "noticing" anything online.
${comps.length ? `- You may name a competitor they use (${comps.join(", ")}), neutrally. Never compare prices with competitors.\n` : ""}${(c.opener_rules ?? []).map((r) => `- ${r}\n`).join("")}- No em dashes, no exclamation marks, no "quick question", no "I hope", no "just reaching out", no buzzwords.

Tiers:
- engaged: they keep coming back and we know their business; assume they're interested but something is stopping them from booking.
  Name the pain behind the topic they've been reading about (never say how we know), pitch the fix, and lead with an approved
  offer tied to their situation.
- signal: we know less. Lead with the single strongest signal or sub-segment point, pitch the fix, ask.

Return JSON only: {"fact_used": "<the fact you built on>", "opener": "<the message>"}`;
}

const OutSchema = z.object({ fact_used: z.string().min(3).max(300), opener: z.string().min(20).max(400) });

const BANNED = [/—/, /!/, /\bvisit(ed|ing)?\b/i, /\bour (site|website|ads?|app|blog|guide)\b/i, /\bnoticed\b/i, /\bsaw you\b/i, /\bquick question\b/i, /\bhope\b/i, /^hi\b/i, /^(at (about|roughly|around)|with a new|for a)\b/i, /\bcheck ?list\b/i, /\bshort list\b/i, /(^|[.?]\s+)(how|who)\b[^.?]*\?$/i];

function extraBanned(): RegExp[] {
  return (company().banned_phrases ?? []).flatMap((p) => {
    try {
      return [new RegExp(p, "i")];
    } catch {
      return [];
    }
  });
}

export function openerProblems(text: string): string[] {
  const out: string[] = [];
  if (text.length > OPENER_MAX_CHARS) out.push(`${text.length} characters, max ${OPENER_MAX_CHARS}`);
  for (const re of [...BANNED, ...extraBanned()]) if (re.test(text)) out.push(`matches ${re}`);
  return out;
}

function userPrompt(name: string, f: OpenerFacts): string {
  return [
    `Company: ${name}`,
    `Tier: ${f.tier}`,
    "",
    "Business facts:",
    ...(f.business.length ? f.business.map((x) => `- ${x}`) : ["- (none)"]),
    "",
    "Signals (from our own data, the strongest first):",
    ...(f.signals.length ? f.signals.map((x) => `- ${x}`) : ["- (none)"]),
    "",
    "What they've been researching (use the TOPIC to choose the advice; never reveal how we know):",
    ...(f.research.length ? f.research.map((x) => `- ${x}`) : ["- (nothing recorded)"]),
  ].join("\n");
}

async function ask(graphed: Graphed, messages: { role: string; content: string }[]): Promise<{ text: string; usd: number }> {
  const res = await fetch(graphed.openRouter.chatCompletionsUrl(), {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${graphed.token}` },
    body: JSON.stringify({ model: MODEL, temperature: 0.4, max_tokens: 2000, response_format: { type: "json_object" }, messages }),
    signal: AbortSignal.timeout(90_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const body = (await res.json()) as { choices?: { message?: { content?: string } }[]; usage?: { cost?: number } };
  return { text: body.choices?.[0]?.message?.content ?? "", usd: Number(body.usage?.cost ?? 0) };
}

export interface OpenerResult { accountId: string; name: string; tier: OpenerTier; fact: string; opener: string | null; problems: string[]; usd: number; error?: string }

export async function writeOpener(graphed: Graphed, detail: Detail): Promise<OpenerResult> {
  const name = detail.account.name ?? detail.account.domain;
  const facts = openerFacts(detail);
  const messages = [{ role: "system", content: openerSystemPrompt() }, { role: "user", content: userPrompt(name, facts) }];
  let usd = 0;
  let last: { fact: string; opener: string; problems: string[] } | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await ask(graphed, messages);
      usd += r.usd;
      const json = r.text.slice(r.text.indexOf("{"), r.text.lastIndexOf("}") + 1);
      const parsed = OutSchema.safeParse(JSON.parse(json || "{}"));
      if (!parsed.success) throw new Error(`bad JSON: ${r.text.slice(0, 160)}`);
      const opener = parsed.data.opener.trim().replace(/\s+/g, " ");
      const problems = openerProblems(opener);
      last = { fact: parsed.data.fact_used, opener, problems };
      if (!problems.length) break;
      messages.push({ role: "assistant", content: r.text }, { role: "user", content: `Rewrite it. Problems: ${problems.join("; ")}. Same JSON shape.` });
    } catch (e) {
      if (attempt === 1) return { accountId: String(detail.account.id), name, tier: facts.tier, fact: "", opener: null, problems: [], usd, error: (e as Error).message };
    }
  }
  return { accountId: String(detail.account.id), name, tier: facts.tier, fact: last?.fact ?? "", opener: last && !last.problems.length ? last.opener : null, problems: last?.problems ?? [], usd };
}

/** Saves the reviewed drafts from the last dry run (app_settings.opener_preview) exactly as reviewed, without another model call. */
export async function applyOpenerPreview(db: Kysely<Database>, log: (m: string) => void = console.log): Promise<number> {
  const row = await db.selectFrom("app_settings").select("value").where("key", "=", "opener_preview").executeTakeFirst();
  const v = (typeof row?.value === "string" ? JSON.parse(row.value) : row?.value) as { results?: OpenerResult[] } | undefined;
  let n = 0;
  for (const r of v?.results ?? []) {
    if (!r.opener || openerProblems(r.opener).length) continue;
    await db.updateTable("accounts").set({ opener_text: r.opener, opener_tier: r.tier, opener_fact: r.fact, opener_model: MODEL, opener_at: new Date() }).where("id", "=", r.accountId).execute();
    n++;
  }
  log(`${n} reviewed openers saved from the preview`);
  return n;
}

/**
 * Writes openers for the first `top` accounts on /top (its default order), or for explicit ids. `dryRun` stores the drafts in
 * app_settings.opener_preview only. Otherwise each passing line is saved on the account (opener_text …) and shown on the account
 * page in place of the rule-based line. Lines that still break a rule after one rewrite are not saved.
 */
export async function runOpeners(db: Kysely<Database>, graphed: Graphed, opts: { top?: number; ids?: string[]; dryRun?: boolean; missingOnly?: boolean; capUsd?: number; concurrency?: number; log?: (m: string) => void }): Promise<OpenerResult[]> {
  const log = opts.log ?? console.log;
  const cap = opts.capUsd ?? RUN_CAP_USD;
  let ids = opts.ids ?? [];
  if (!ids.length) {
    // /top in its own order. searchAccounts pages at 200, so walk pages up to `top`.
    const want = opts.top ?? 50;
    for (let page = 1; ids.length < want; page++) {
      const r = await searchAccounts(db, topFilters(), page, 200);
      ids.push(...r.rows.map((x) => String(x.id)));
      if (r.rows.length < 200) break;
    }
    ids = ids.slice(0, want);
  }
  if (opts.missingOnly && ids.length) {
    const fresh = await db.selectFrom("accounts").select("id").where("id", "in", ids).where("opener_text", "is not", null)
      .where("opener_at", ">", new Date(Date.now() - OPENER_FRESH_DAYS * 86400000)).execute();
    const have = new Set(fresh.map((r) => String(r.id)));
    ids = ids.filter((id) => !have.has(id));
  }
  log(`${ids.length} accounts to write`);
  const results: OpenerResult[] = [];
  let spent = 0;
  let next = 0;
  const worker = async () => {
    while (next < ids.length) {
      if (spent >= cap) return;
      const id = ids[next++];
      const detail = await getAccountDetail(db, id);
      if (!detail) continue;
      const r = await writeOpener(graphed, detail);
      spent += r.usd;
      results.push(r);
      log(`${r.accountId} ${r.name} [${r.tier}] ${r.opener ?? `NOT SAVED: ${r.error ?? r.problems.join("; ")}`}`);
      if (!opts.dryRun && r.opener) {
        await db.updateTable("accounts").set({ opener_text: r.opener, opener_tier: r.tier, opener_fact: r.fact, opener_model: MODEL, opener_at: new Date() }).where("id", "=", id).execute();
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(opts.concurrency ?? 1, 8)) }, worker));
  if (spent >= cap) log(`stopped at the $${cap} cap ($${spent.toFixed(2)} spent); rerun with --missing-only to continue`);
  const value = JSON.stringify({ at: new Date().toISOString(), dryRun: !!opts.dryRun, usd: Number(spent.toFixed(4)), results });
  await db.insertInto("app_settings").values({ key: opts.dryRun ? "opener_preview" : "opener_last_run", value })
    .onConflict((oc) => oc.column("key").doUpdateSet({ value, updated_at: new Date() })).execute();
  log(`${results.filter((r) => r.opener).length}/${results.length} openers ${opts.dryRun ? "drafted" : "saved"}, $${spent.toFixed(3)}`);
  return results;
}
