import { createHash } from "node:crypto";
import { sql, type Kysely } from "kysely";
import { z } from "zod";
import type { Graphed } from "@graphed-inc/sdk";
import type { Database } from "../db/types";
import { companyDomains, hubspotTime } from "./crm-lifecycle";
import { refreshCurrent } from "./current";
import { companyFacts, companyName, competitorPatterns, competitors, matchTool, painPoints, toolNames, toolSlugs } from "./company";
import { LOST_REASONS, LOST_REASON_GROUP, PAIN_TAGS, picklistReason, type LostReason, type PainTag } from "./call-taxonomy";
import { callNoteConfig, hcf, hubspotSchema, loadHubspotFields, hf, salesPipelineLabel } from "./hubspot";
import { releaseModelSpend, reserveModelSpend } from "./enrichment";

// Competitive intel from sales conversations: which tools prospects use, when those renew, the real reason a deal was
// lost and the pains they describe. Notes are read whole (no keyword gate), pains get fixed tags (call-taxonomy.ts),
// and every lost deal (sales_pipeline_label in clients/hubspot.json) gets its real reason. The seller facts (who we are, competitors, the pains we
// solve) come from clients/company.json, so the prompts fit any company.
//
// A meeting recorder (Fireflies by default) logs every recorded meeting to HubSpot as a note holding the whole
// summary; clients/hubspot.json call_notes picks which notes count (the recorder's link host, and markers that
// exclude notes such as AI research write-ups). So the warehouse holds the calls and this runs in the cloud job
// with no MCP. Custom deal / contact properties come from clients/hubspot.json fields. Sources, all free to read,
// non-customer companies only:
//   note         recorded-call notes
//   deal_cc      deal how_heard + competition + identify_pain + closed_lost_reason fields
//   contact_cc   contact contact_how_heard field
//   contact_tool contact contact_competitor_used field (structured: no model call)
//   lost_deal    one lost deal: the rep's picklist + own words + competitor field + next step, plus the
//                last 3 recorded calls before the loss → the REAL reason. A deal with nothing but a picklist value is
//                mapped without a model call.
// A cheap model reads each text once (re-read only when the text or the prompt version changes) and returns the
// tools and how they relate (using / chose / evaluating / left / tried), a stated renewal, pains + pain tags, the
// trigger and one quote. rollupCallIntel() turns those into account columns and tech_<tool> observations.
//
// Renewal: a stated renewal wins. When we only know the tool, assume they started it about when
// they'd have started with us, i.e. the call date (or the loss), so the estimate is that date's next anniversary
// (call_renewal = the anchor, call_renewal_basis = 'estimated'; query.ts NEXT_RENEWAL rolls it forward).

type DB = Kysely<Database>;
const HS = hubspotSchema();
const MODEL = "anthropic/claude-haiku-5.5";
const USD_PER_TOKEN = { in: 1e-6, out: 5e-6 };
export const CALL_INTEL_MONTHLY_CAP_USD = 15;
// Months with a raised cap ("YYYY-MM" → USD), e.g. for a one-off backfill. The daily job reads this too, so a month
// whose backfill crossed the default cap keeps reading new calls (otherwise nothing new is read until the next month).
export const CALL_INTEL_MONTH_CAPS: Record<string, number> = {};
export function callIntelMonthCap(now = new Date()): number {
  return CALL_INTEL_MONTH_CAPS[now.toISOString().slice(0, 7)] ?? CALL_INTEL_MONTHLY_CAP_USD;
}
export const CALL_INTEL_APPROVAL =
  "Call intel: a cheap model reads sales-call notes and lost deals (~$0.002 each), capped at $15/month by default " +
  "(CALL_INTEL_MONTHLY_CAP_USD); a one-month raise for a backfill is passed with --month-cap or set in CALL_INTEL_MONTH_CAPS.";
// Bump to re-read every text with the current prompt (a changed hash = pending; the old result stays until then).
const NOTE_VERSION = "v2";
const LOST_VERSION = "l1";

/** Competitor names and aliases as one regex alternation (clients/company.json). */
function toolWords(): string {
  return Object.values(competitorPatterns()).map((re) => `(?:${re.source})`).join("|");
}
/** Words that mark the useful part of a long note: competitors, renewals, outsourcing, manual work. */
function keywords(): string {
  return [toolWords(), "renewal|renews|contract|agency|freelancer|consultant|in-house|by hand|manually|spreadsheet"].filter(Boolean).join("|");
}
const SNIPPET_MAX = 9000; //       most notes (median 6.2K chars) are read whole
const LOST_NOTE_MAX = 2800; //     per call in a lost-deal read (the overview sits at the top of each note)
const LOST_NOTES = 3;
export const SOURCE_NAME = "call_intel";
const PRECEDENCE = 60; // a prospect saying it on a call beats a storefront scan's no-match (same level as rep-logged deals)

/** Tool slugs the model may return: the competitors and alternatives in clients/company.json, plus "other". */
export function toolSlugList(): string[] {
  return [...toolSlugs(), "other"];
}
const isToolSlug = (t: string) => toolSlugList().includes(t);
const isCompetitor = (t: string) => competitors().some((c) => c.key === t);
const RELATIONS = ["using", "chose", "evaluating", "left", "tried"] as const;

const validTags = (a: string[]) => [...new Set(a.map((t) => t.trim().toLowerCase()).filter((t): t is PainTag => (PAIN_TAGS as readonly string[]).includes(t)))];

const ExtractSchema = z.object({
  about_prospect: z.boolean(),
  tools: z.array(z.object({
    tool: z.string().transform((t) => t.trim().toLowerCase()).refine(isToolSlug, { message: "unknown tool slug" }),
    other_name: z.string().max(40).nullish(),
    relation: z.enum(RELATIONS),
  })).default([]).transform((a) => a.slice(0, 8)),
  renewal: z.object({ year: z.number().int().min(2020).max(2035).nullish(), month: z.number().int().min(1).max(12).nullish(), day: z.number().int().min(1).max(31).nullish(), text: z.string().max(200).nullish() }).nullish(),
  pains: z.array(z.string()).default([]).transform((a) => a.map((p) => p.slice(0, 80)).slice(0, 4)),
  pain_tags: z.array(z.string()).default([]).transform(validTags),
  trigger: z.string().nullish().transform((v) => v?.slice(0, 200) ?? null),
  quote: z.string().nullish().transform((v) => v?.slice(0, 300) ?? null),
});
export type Extract = z.infer<typeof ExtractSchema>;

const DateSchema = z.object({ year: z.number().int().min(2020).max(2035).nullish(), month: z.number().int().min(1).max(12).nullish(), day: z.number().int().min(1).max(31).nullish(), text: z.string().max(200).nullish() });

const LostSchema = z.object({
  real_reason: z.enum(LOST_REASONS).catch("other"),
  lost_to: z.string().max(40).nullish().transform((v) => (v ? canonicalTool(v) : null)),
  detail: z.string().nullish().transform((v) => v?.slice(0, 220) ?? null),
  evidence: z.enum(["call", "rep_note", "picklist"]).catch("picklist"),
  revisit: DateSchema.nullish().catch(null),
  revisit_when: z.string().nullish().transform((v) => v?.slice(0, 120) ?? null),
  confidence: z.enum(["high", "medium", "low"]).catch("low"),
});
export type LostExtract = z.infer<typeof LostSchema>;
/** What's stored for a lost deal: the model's read plus the rep's picklist value as entered. */
const LostStoredSchema = LostSchema.extend({ rep: z.string().nullish() });
export type LostStored = z.infer<typeof LostStoredSchema>;

/** What each pain tag means for this company's buyers (company.json pain_points), for the prompts. */
function painGuide(): string {
  const byTag = new Map<string, string[]>();
  for (const p of painPoints()) byTag.set(p.tag, [...(byTag.get(p.tag) ?? []), p.text]);
  return PAIN_TAGS.map((t) => `${t}${byTag.has(t) ? ` = ${byTag.get(t)!.join("; ")}` : ""}`).join("; ");
}

/** The tool slugs with their names, for the prompts. */
function toolGuide(): string {
  const names = toolNames();
  return toolSlugs().map((k) => `${k} (${names[k] ?? k})`).join(", ");
}

/** The note-reading prompt, built from clients/company.json. */
export function noteSystemPrompt(): string {
  const us = companyName();
  return `You read one note from ${us}'s sales process. About the seller:
${companyFacts()}

The note is a meeting summary, a rep's attribution note, or CRM fields about ONE prospect company. Extract only what the note says about the PROSPECT's own setup for the problem ${us} solves. Reply with JSON only:
{"about_prospect": bool, "tools": [{"tool": slug, "other_name": string|null, "relation": "using|chose|evaluating|left|tried"}], "renewal": {"year": int|null, "month": 1-12|null, "day": int|null, "text": "their words"}|null, "pains": ["≤6 words", ...], "pain_tags": [tag, ...], "trigger": "≤15 words"|null, "quote": "≤200 chars, verbatim from the prospect"|null}

tool slugs: ${toolGuide()}, other (any other vendor for the same job: put its name in other_name).
relation: using = runs it today; chose = picked it instead of ${us}; evaluating = comparing it with ${us} now; left = moved off it (including to ${us}); tried = used it before and stopped.
renewal: ONLY a renewal/contract end date for their CURRENT tool or vendor for this job that the note states (e.g. "contract renews in January"). Turn relative dates ("renewal next week", "in two months") into a month using the note's date. Month alone is fine. Never guess.
pains: their complaints or needs about this problem, specific (e.g. "agency fee rose to $5K/mo", "slow support", "reports built by hand every week").
pain_tags: every category their pains fall into, from this list only: ${PAIN_TAGS.join(", ")}. (${painGuide()}.) Only tags the note supports; [] is fine.
trigger: why they are looking now (e.g. "new funding round", "contract renewal in January").
about_prospect = false when the note is internal research, a partner/vendor discussion, a ${us} customer onboarding or support call, or doesn't describe this prospect's setup; then leave the rest empty.
Mentions of a competitor in ${us}'s pitch, or tools the PARTNER/REFERRER uses, are not the prospect's tools. Empty arrays and nulls are fine.`;
}

/** The lost-deal prompt, built from clients/company.json. */
export function lostSystemPrompt(): string {
  const us = companyName();
  return `You read the record of ONE lost sales deal at ${us}. About the seller:
${companyFacts()}

The record has the rep's picklist reason, the rep's own words, the competitor field, the rep's next-step note, and summaries of the sales calls before the deal was lost. Work out the REAL reason they didn't buy. Reps often pick a lazy picklist value ("went dark", "timing", "doesn't see value") when their own note or the calls show the cause (renewed their current vendor, chose a competitor, a missing integration, kept it with an agency). Reply with JSON only:
{"real_reason": reason, "lost_to": string|null, "detail": "≤25 words, specific"|null, "evidence": "call|rep_note|picklist", "revisit": {"year": int|null, "month": 1-12|null, "day": int|null, "text": "their words"}|null, "revisit_when": "≤12 words"|null, "confidence": "high|medium|low"}

real_reason, one of:
chose_competitor = picked another vendor instead of us; renewed_incumbent = stayed with or renewed the vendor they already used; in_house = decided to keep doing it themselves; agency_or_firm = an agency, freelancer or outside firm handles it; integration_missing = we lacked an integration they need; feature_gap = we lacked a capability; price = too expensive or no budget; no_value = not painful enough to pay to fix; too_early = the need isn't big enough yet; timing = they chose to wait for a stated reason (migration, busy season, fiscal year) and no competitor or renewal decided it; internal_change = acquisition, shutdown, system migration, leadership change; trust_references = wanted references or proof we couldn't give, or doubted accuracy or stability; not_icp = wrong fit or bad lead; went_dark = stopped responding and nothing in the record explains why; other.
Prefer the most specific cause the record supports. If a competitor renewal or contract decided it, that's renewed_incumbent, not timing.
lost_to: the vendor or option they went with, as a slug when it is one of ${toolSlugs().join(", ")}; otherwise the vendor's name; null if none.
detail: the specifics in plain words (e.g. "current vendor renewal came first; cost had risen to $5K/yr", "needed a Salesforce integration", "moving CRMs, back in 4 months").
evidence: where the real reason came from: call (a call summary), rep_note (the rep's own words or next step), picklist (nothing beyond the picklist).
revisit: a date the prospect or rep gave to come back or decide again (e.g. "after Q1", "renewal in January"); turn relative dates into a month using the lost date. Never guess. revisit_when: the condition to come back, if any (e.g. "when the Salesforce integration ships").
confidence: high when the record states the cause plainly, medium when it is implied, low when it is a guess from the picklist alone.`;
}

export interface CallIntelReport {
  /** Why no note was read this run (paid enrichment off, or a spend limit), when that happened. */
  blocked?: string;
  fetched: Record<string, number>;
  extracted: number;
  failed: number;
  skipped: number;
  usd: number;
  pending: number;
  accounts: number;
  tools: Record<string, number>;
  statedRenewals: number;
  lost: { accounts: number; differs: number; reasons: Record<string, number> };
  painTags: Record<string, number>;
  techObservations: { added: number; retired: number };
}

type Company = { id: string; dom: string | null; web: string | null; extra: string | null };
type TextItem = { source: string; sourceId: string; at: number; text: string; companies: Company[]; structured?: Extract | LostStored; rep?: string | null };

const stripHtml = (s: string) =>
  s.replace(/<(br|\/p|\/div|\/li|\/h\d)[^>]*>/gi, "\n").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#39;|&rsquo;/g, "'").replace(/&quot;/g, '"').replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();

/** The note's head (title, attendees) plus windows around every keyword hit, capped. Short notes come back whole. */
export function snippet(text: string, max = SNIPPET_MAX): string {
  if (text.length <= max) return text;
  const re = new RegExp(keywords(), "gi");
  const spans: [number, number][] = [];
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const s = Math.max(0, m.index - 450), e = Math.min(text.length, m.index + 550);
    const last = spans[spans.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else spans.push([s, e]);
  }
  const head = Math.min(text.length, Math.round(max / 2)); // the overview and first sections, then the keyword windows
  let out = text.slice(0, head);
  for (const [s, e] of spans) {
    if (out.length >= max) break;
    if (e <= head) continue;
    out += " … " + text.slice(Math.max(s, head), e);
  }
  return out.slice(0, max);
}

const isCustomer = (stage: string | null | undefined) => /^(customer|evangelist)$/i.test((stage ?? "").trim());
const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 32);
/**
 * A sales-call note: a meeting-recorder note (its body links clients/hubspot.json call_notes.host, default
 * app.fireflies.ai) that carries none of call_notes.exclude_markers (e.g. AI research notes). Shared with the
 * sales_call prospect source. The config values are checked to plain characters before they are inlined.
 */
export function salesCallNoteFilter(alias = "n"): string {
  const { host, markers } = callNoteConfig();
  const body = `${alias}.property_hs_note_body`;
  const exclude = markers.length ? ` and not match(${body}, '(?i)(${markers.join("|")})')` : "";
  return `positionCaseInsensitive(${body}, '${host}') > 0${exclude}`;
}
/** tam_source of accounts added because we had a sales call with them (prospect-sources.ts, source sales_call). */
export const SALES_CALL_SOURCE = "Sales call (not in TAM sheet)";
const isLost = (source: string) => source === "lost_deal";

/** Reads the source texts from the warehouse. `sinceDays` limits notes to recent ones (daily run); null = all. */
async function fetchTexts(graphed: Graphed, sinceDays: number | null, log: (m: string) => void, backfillCompanies: string[] = []): Promise<TextItem[]> {
  const items: TextItem[] = [];
  // Companies just added from sales calls (prospect-sources.ts) are read from their whole history, not just the last
  // `sinceDays`, until each has been read; the normal caps still apply.
  const back = backfillCompanies.length ? backfillCompanies.map(Number).filter(Number.isFinite).join(",") : "";
  const since = sinceDays === null ? "" : back
    ? `and (n.property_hs_timestamp > now() - interval ${Math.round(sinceDays)} day or ec.company_id in (${back}))`
    : `and n.property_hs_timestamp > now() - interval ${Math.round(sinceDays)} day`;
  type Meta = { id: string; at: string; cids: string[]; doms: (string | null)[]; webs: (string | null)[]; extras: (string | null)[]; stages: (string | null)[] };
  await loadHubspotFields(graphed);
  const meta = (await graphed.warehouse.query<Meta>(
    `select toString(n.engagement_id) as id, toString(any(n.property_hs_timestamp)) as at,
       groupArray(toString(c.id)) as cids, groupArray(c.property_domain) as doms, groupArray(c.property_website) as webs,
       groupArray(${hf("company", "property_hs_additional_domains", "c.")}) as extras, groupArray(c.property_lifecyclestage) as stages
     from ${HS}.engagement_note n
     join ${HS}.engagement_company ec on ec.engagement_id = n.engagement_id
     join ${HS}.company c on c.id = ec.company_id
     where coalesce(n._fivetran_deleted, false) = false and coalesce(c._fivetran_deleted, false) = false
       and ${salesCallNoteFilter()} ${since}
     group by n.engagement_id`,
  )).results.filter((m) => !m.stages.some(isCustomer));
  const bodies = await noteBodies(graphed, meta.map((m) => m.id));
  for (const m of meta) {
    const body = bodies.get(m.id);
    if (!body) continue;
    items.push({ source: "note", sourceId: m.id, at: hubspotTime(m.at) ?? Date.now(), text: snippet(stripHtml(body)),
      companies: m.cids.map((id, k) => ({ id, dom: m.doms[k], web: m.webs[k], extra: m.extras[k] })) });
  }
  log(`call intel: ${items.length} call notes on non-customer companies`);

  type DealRow = { id: string; at: string; cc: string | null; comp: string | null; pain: string | null; lost: string | null; cid: string; dom: string | null; web: string | null; extra: string | null; stage: string | null };
  await loadHubspotFields(graphed);
  const deals = (await graphed.warehouse.query<DealRow>(
    `select toString(d.deal_id) as id, toString(coalesce(d.property_hs_v_2_date_entered_closedlost, d.property_createdate)) as at,
       ${hcf("deal", "how_heard", "d.")} as cc, ${hcf("deal", "competition", "d.")} as comp, ${hcf("deal", "identify_pain", "d.")} as pain, ${hcf("deal", "closed_lost_reason", "d.")} as lost,
       toString(c.id) as cid, c.property_domain as dom, c.property_website as web, ${hf("company", "property_hs_additional_domains", "c.")} as extra, c.property_lifecyclestage as stage
     from ${HS}.deal d
     join (select distinct deal_id, company_id from ${HS}.deal_company) dc on dc.deal_id = d.deal_id
     join ${HS}.company c on c.id = dc.company_id
     where coalesce(d._fivetran_deleted, false) = false and coalesce(c._fivetran_deleted, false) = false
       and (coalesce(${hcf("deal", "how_heard", "d.")}, '') != '' or coalesce(${hcf("deal", "competition", "d.")}, '') != '' or coalesce(${hcf("deal", "identify_pain", "d.")}, '') != '')`,
  )).results;
  const byDeal = new Map<string, TextItem>();
  for (const r of deals) {
    if (isCustomer(r.stage)) continue;
    const text = [r.cc && `How they heard / context: ${r.cc}`, r.comp && `Competition: ${r.comp}`, r.pain && `Pain: ${r.pain}`, r.lost && `Closed-lost reason: ${r.lost}`].filter(Boolean).join("\n");
    if (!new RegExp(`${keywords()}|pain|cost|price|support|problem|need`, "i").test(text)) continue;
    const it = byDeal.get(r.id) ?? { source: "deal_cc", sourceId: r.id, at: hubspotTime(r.at) ?? Date.now(), text, companies: [] };
    it.companies.push({ id: r.cid, dom: r.dom, web: r.web, extra: r.extra });
    byDeal.set(r.id, it);
  }
  items.push(...byDeal.values());

  type ContactRow = { id: string; at: string; cc: string | null; tool: string | null; cid: string; dom: string | null; web: string | null; extra: string | null; stage: string | null };
  await loadHubspotFields(graphed);
  const contacts = (await graphed.warehouse.query<ContactRow>(
    `select toString(ct.id) as id, toString(ct.property_createdate) as at, ${hcf("contact", "contact_how_heard", "ct.")} as cc, ${hcf("contact", "contact_competitor_used", "ct.")} as tool,
       toString(c.id) as cid, c.property_domain as dom, c.property_website as web, ${hf("company", "property_hs_additional_domains", "c.")} as extra, c.property_lifecyclestage as stage
     from ${HS}.contact ct
     join (select distinct contact_id, company_id from ${HS}.contact_company) cc on cc.contact_id = ct.id
     join ${HS}.company c on c.id = cc.company_id
     where coalesce(ct._fivetran_deleted, false) = false and coalesce(c._fivetran_deleted, false) = false
       and (coalesce(${hcf("contact", "contact_how_heard", "ct.")}, '') != '' or coalesce(${hcf("contact", "contact_competitor_used", "ct.")}, '') != '')`,
  )).results;
  const byContact = new Map<string, TextItem>();
  const byContactTool = new Map<string, TextItem>();
  for (const r of contacts) {
    if (isCustomer(r.stage)) continue;
    const company = { id: r.cid, dom: r.dom, web: r.web, extra: r.extra };
    const at = hubspotTime(r.at) ?? Date.now();
    if (r.cc && new RegExp(keywords(), "i").test(r.cc)) {
      const it = byContact.get(r.id) ?? { source: "contact_cc", sourceId: r.id, at, text: `How they heard / context: ${r.cc}`, companies: [] };
      it.companies.push(company);
      byContact.set(r.id, it);
    }
    const slug = matchTool(r.tool) ?? "";
    if (isToolSlug(slug) && slug !== "other") {
      const it = byContactTool.get(r.id) ?? {
        source: "contact_tool", sourceId: r.id, at, text: `contact_competitor_used=${slug}`, companies: [],
        structured: { about_prospect: true, tools: [{ tool: slug as Extract["tools"][number]["tool"], relation: "using" }], pains: [], pain_tags: [], renewal: null, trigger: null, quote: null },
      };
      it.companies.push(company);
      byContactTool.set(r.id, it);
    }
  }
  items.push(...byContact.values(), ...byContactTool.values());
  log(`call intel: ${byDeal.size} deal summaries, ${byContact.size} contact summaries, ${byContactTool.size} contact tool fields`);

  items.push(...(await fetchLostDeals(graphed, sinceDays, log, back)));
  return items;
}

/** Note bodies by engagement id, 100 per query. */
async function noteBodies(graphed: Graphed, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    for (const r of (await graphed.warehouse.query<{ id: string; b: string }>(
      `select toString(engagement_id) as id, any(property_hs_note_body) as b from ${HS}.engagement_note where engagement_id in (${chunk.map(Number).join(",")}) group by engagement_id`,
    )).results) out.set(r.id, r.b);
  }
  return out;
}

const DAY = 86400000;
const ymd = (t: number) => new Date(t).toISOString().slice(0, 10);

/**
 * Lost deals (in clients/hubspot.json sales_pipeline_label, or every pipeline; lost in the last `sinceDays`, or all), each with the rep's fields and the last 3
 * recorded calls on its companies before the loss. A deal with no calls, no rep note and no next step is mapped from
 * the picklist alone (no model call).
 */
async function fetchLostDeals(graphed: Graphed, sinceDays: number | null, log: (m: string) => void, backfillCompanies = ""): Promise<TextItem[]> {
  const lostAt = "coalesce(d.property_hs_v_2_date_entered_closedlost, d.property_closedate)";
  const since = sinceDays === null ? "" : backfillCompanies
    ? `and (${lostAt} > now() - interval ${Math.round(sinceDays)} day or c.id in (${backfillCompanies}))`
    : `and ${lostAt} > now() - interval ${Math.round(sinceDays)} day`;
  const pipeline = salesPipelineLabel(); // clients/hubspot.json sales_pipeline_label; "" = every pipeline
  type Row = { id: string; name: string | null; amt: string | null; at: string; pick: string | null; txt: string | null; comp: string | null; nxt: string | null; cid: string; dom: string | null; web: string | null; extra: string | null; stage: string | null };
  await loadHubspotFields(graphed);
  const rows = (await graphed.warehouse.query<Row>(
    `select toString(d.deal_id) as id, d.property_dealname as name, toString(d.property_amount) as amt, toString(${lostAt}) as at,
       ${hcf("deal", "lost_reason_picklist", "d.")} as pick, ${hcf("deal", "closed_lost_reason", "d.")} as txt, ${hcf("deal", "competitor_used", "d.")} as comp, d.property_hs_next_step as nxt,
       toString(c.id) as cid, c.property_domain as dom, c.property_website as web, ${hf("company", "property_hs_additional_domains", "c.")} as extra, c.property_lifecyclestage as stage
     from ${HS}.deal d
     join (select distinct deal_id, company_id from ${HS}.deal_company) dc on dc.deal_id = d.deal_id
     join ${HS}.company c on c.id = dc.company_id
     ${pipeline ? `join ${HS}.deal_pipeline p on p.pipeline_id = d.deal_pipeline_id` : ""}
     where coalesce(d._fivetran_deleted, false) = false and coalesce(c._fivetran_deleted, false) = false
       ${pipeline ? `and p.label = %(pipeline)s` : ""} and lower(toString(d.property_hs_is_closed_lost)) in ('true', '1') ${since}`,
    pipeline ? { pipeline } : undefined,
  )).results;
  type Deal = Omit<Row, "cid" | "dom" | "web" | "extra" | "stage"> & { companies: Company[]; customer: boolean };
  const deals = new Map<string, Deal>();
  for (const r of rows) {
    const d = deals.get(r.id) ?? { id: r.id, name: r.name, amt: r.amt, at: r.at, pick: r.pick, txt: r.txt, comp: r.comp, nxt: r.nxt, companies: [], customer: false };
    d.companies.push({ id: r.cid, dom: r.dom, web: r.web, extra: r.extra });
    d.customer ||= isCustomer(r.stage);
    deals.set(r.id, d);
  }
  const live = [...deals.values()].filter((d) => !d.customer);

  // The recorded calls on those companies, newest first, then the bodies of the ones each deal reads.
  const cids = [...new Set(live.flatMap((d) => d.companies.map((c) => c.id)))];
  const notesByCompany = new Map<string, { id: string; at: number }[]>();
  for (let i = 0; i < cids.length; i += 300) {
    for (const r of (await graphed.warehouse.query<{ cid: string; id: string; at: string }>(
      `select toString(ec.company_id) as cid, toString(n.engagement_id) as id, toString(any(n.property_hs_timestamp)) as at
       from ${HS}.engagement_note n join ${HS}.engagement_company ec on ec.engagement_id = n.engagement_id
       where ec.company_id in (${cids.slice(i, i + 300).map(Number).join(",")}) and coalesce(n._fivetran_deleted, false) = false
         and ${salesCallNoteFilter()}
       group by ec.company_id, n.engagement_id`,
    )).results) {
      const at = hubspotTime(r.at);
      if (at !== null) notesByCompany.set(r.cid, [...(notesByCompany.get(r.cid) ?? []), { id: r.id, at }]);
    }
  }
  const picks = new Map<string, { id: string; at: number }[]>();
  for (const d of live) {
    const lost = hubspotTime(d.at) ?? Date.now();
    const seen = new Set<string>();
    const notes = d.companies.flatMap((c) => notesByCompany.get(c.id) ?? [])
      .filter((n) => n.at <= lost + 2 * DAY && n.at >= lost - 540 * DAY && !seen.has(n.id) && (seen.add(n.id), true))
      .sort((a, b) => b.at - a.at).slice(0, LOST_NOTES);
    picks.set(d.id, notes);
  }
  const bodies = await noteBodies(graphed, [...new Set([...picks.values()].flat().map((n) => n.id))]);

  const items: TextItem[] = [];
  let structured = 0, ignored = 0;
  for (const d of live) {
    const at = hubspotTime(d.at) ?? Date.now();
    const pick = picklistReason(d.pick);
    if (pick && pick.reason === null) { ignored++; continue; } // test / duplicate deals
    const calls = (picks.get(d.id) ?? []).map((n) => ({ at: n.at, text: bodies.get(n.id) })).filter((n): n is { at: number; text: string } => !!n.text);
    const txt = (d.txt ?? "").trim(), nxt = (d.nxt ?? "").trim();
    if (!calls.length && !txt && nxt.length < 4) {
      if (!pick?.reason) { ignored++; continue; }
      const tool = lostToFromField(d.comp, pick.reason);
      items.push({ source: "lost_deal", sourceId: d.id, at, companies: d.companies, rep: pick.rep, text: `${LOST_VERSION}|picklist=${d.pick}|comp=${d.comp ?? ""}`,
        structured: { real_reason: pick.reason, lost_to: tool, detail: null, evidence: "picklist", revisit: null, revisit_when: null, confidence: "low", rep: pick.rep } });
      structured++;
      continue;
    }
    const amount = Number(d.amt);
    const text = [
      `Deal: ${d.name ?? "(no name)"}${amount > 0 ? ` · $${Math.round(amount).toLocaleString("en-US")}` : ""} · lost ${ymd(at)}`,
      `Rep picklist reason: ${d.pick || "(blank)"}`,
      `Rep's lost reason, own words: ${txt || "(blank)"}`,
      `Competitor field: ${d.comp || "(blank)"}`,
      `Rep's next-step note: ${nxt || "(blank)"}`,
      ...(calls.length
        ? calls.map((c, k) => `\nSales call ${k + 1} of ${calls.length} (${ymd(c.at)}):\n${stripHtml(c.text).slice(0, LOST_NOTE_MAX)}`)
        : ["\nNo recorded sales calls."]),
    ].join("\n");
    items.push({ source: "lost_deal", sourceId: d.id, at, companies: d.companies, rep: pick?.rep ?? null, text });
  }
  log(`call intel: ${items.length} lost deals (${items.length - structured} to read, ${structured} picklist-only), ${ignored} ignored, ${deals.size - live.length} on customers`);
  return items;
}

/** The deal's competitor field as a lost-to value, when the reason means they went with something. */
function lostToFromField(comp: string | null, reason: LostReason): string | null {
  if (reason === "in_house") return "manual";
  if (reason === "agency_or_firm") return "agency";
  if (LOST_REASON_GROUP[reason] !== "competitor") return null;
  const v = canonicalTool(comp);
  return v && !["none", "unknown", "other"].includes(v) ? v : null;
}

async function extractOne(graphed: Graphed, item: TextItem): Promise<{ result: Extract | LostStored; usd: number } | { error: string; usd: number }> {
  const lost = isLost(item.source);
  const user = lost ? item.text : `Date of this note: ${ymd(item.at)}\n\n${item.text}`;
  try {
    const res = await fetch(graphed.openRouter.chatCompletionsUrl(), {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${graphed.token}` },
      body: JSON.stringify({ model: MODEL, temperature: 0, max_tokens: 1500, response_format: { type: "json_object" }, messages: [{ role: "system", content: lost ? lostSystemPrompt() : noteSystemPrompt() }, { role: "user", content: user }] }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) return { error: `HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`, usd: 0 };
    const body = (await res.json()) as { choices?: { message?: { content?: string }; finish_reason?: string }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } };
    const usd = (body.usage?.prompt_tokens ?? 0) * USD_PER_TOKEN.in + (body.usage?.completion_tokens ?? 0) * USD_PER_TOKEN.out;
    const raw = body.choices?.[0]?.message?.content ?? "";
    const json = raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1);
    if (!json) return { error: `no JSON (finish ${body.choices?.[0]?.finish_reason ?? "?"}): ${raw.slice(0, 200) || JSON.stringify(body).slice(0, 200)}`, usd };
    const parsed = (lost ? LostSchema : ExtractSchema).safeParse(JSON.parse(json));
    if (!parsed.success) return { error: `rejected: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ").slice(0, 200)}`, usd };
    return { result: lost ? { ...(parsed.data as LostExtract), rep: item.rep ?? null } : (parsed.data as Extract), usd };
  } catch (e) {
    return { error: (e as Error).message.slice(0, 200), usd: 0 };
  }
}

// A re-read ADDS its cost to the row (2026-11-09: overwriting it hid re-read spend from the monthly cap). A row
// re-read in a later month carries its older cost into that month, so the cap errs on the safe side.
async function monthSpend(db: DB): Promise<number> {
  const r = await sql<{ usd: string | null }>`select sum(usd) as usd from call_extractions where extracted_at >= date_trunc('month', now())`.execute(db);
  return Number(r.rows[0]?.usd ?? 0);
}

/**
 * Pulls the texts, stores new/changed ones as pending, extracts pending ones (model) under the caps,
 * then rolls everything up onto accounts. Idempotent; rerun to continue.
 *   sources      only extract these sources this run (e.g. ["lost_deal"] for a lost-reason sample); all are still fetched
 *   monthCapUsd  overrides CALL_INTEL_MONTHLY_CAP_USD for this run (only with an admin's OK, for a backfill)
 */
export async function syncCallIntel(db: DB, graphed: Graphed, opts: { sinceDays?: number | null; maxUsd?: number; monthCapUsd?: number; limit?: number; concurrency?: number; sources?: string[]; log?: (m: string) => void } = {}): Promise<CallIntelReport> {
  const log = opts.log ?? (() => {});
  const report: CallIntelReport = { fetched: {}, extracted: 0, failed: 0, skipped: 0, usd: 0, pending: 0, accounts: 0, tools: {}, statedRenewals: 0, lost: { accounts: 0, differs: 0, reasons: {} }, painTags: {}, techObservations: { added: 0, retired: 0 } };
  const sinceDays = opts.sinceDays === undefined ? 21 : opts.sinceDays;
  const items = await fetchTexts(graphed, sinceDays, log, sinceDays === null ? [] : await salesCallBackfillCompanies(db));
  for (const it of items) report.fetched[it.source] = (report.fetched[it.source] ?? 0) + 1;
  const accountIndex = await buildAccountIndex(db);

  // Upsert: a changed text (or prompt version) goes back to pending and keeps its old result until it's re-read, so a
  // version bump never blanks accounts; structured rows are done immediately.
  const existing = new Map((await db.selectFrom("call_extractions").select(["source", "source_id", "text_hash"]).execute()).map((r) => [`${r.source}|${r.source_id}`, r.text_hash]));
  for (const it of items) {
    const h = hash(`${isLost(it.source) ? LOST_VERSION : NOTE_VERSION}|${it.text}`);
    const accountIds = resolveAccounts(accountIndex, it.companies);
    const domains = [...new Set(it.companies.flatMap((c) => companyDomains(c)))];
    const base = { occurred_at: new Date(it.at), company_ids: [...new Set(it.companies.map((c) => c.id))], domains, account_ids: accountIds };
    const prev = existing.get(`${it.source}|${it.sourceId}`);
    if (prev === h) {
      await db.updateTable("call_extractions").set(base as never).where("source", "=", it.source).where("source_id", "=", it.sourceId).execute();
      continue;
    }
    const values = {
      source: it.source, source_id: it.sourceId, text_hash: h, ...base,
      ...(it.structured ? { status: "done", result: JSON.stringify(it.structured), error: null, model: "structured", usd: 0, extracted_at: new Date() } : accountIds.length ? { status: "pending", error: null } : { status: "skipped", error: "no TAM account" }),
    };
    await db.insertInto("call_extractions").values(values as never).onConflict((oc) => oc.columns(["source", "source_id"]).doUpdateSet(values as never)).execute();
  }
  // A full pass sees every note and lost deal, so ones that no longer qualify (AI research notes, reopened or won
  // deals) are dropped; their rollup and tech observations go with them on this run.
  if (opts.sinceDays === null) {
    for (const source of ["note", "lost_deal"]) {
      const keep = items.filter((it) => it.source === source).map((it) => it.sourceId);
      const r = await sql`delete from call_extractions where source = ${source} and not (source_id = any(${keep}::text[]))`.execute(db);
      if (Number(r.numAffectedRows ?? 0)) log(`call intel: dropped ${r.numAffectedRows} ${source} rows that no longer qualify`);
    }
  }
  // Rows that were skipped for having no account get a chance once an account appears.
  await sql`update call_extractions set status = 'pending', error = null where status = 'skipped' and cardinality(account_ids) > 0`.execute(db);

  // Extract pending rows, newest first, under the per-run and monthly caps.
  const monthCap = opts.monthCapUsd ?? callIntelMonthCap();
  let cap = Math.min(opts.maxUsd ?? 2, monthCap - (await monthSpend(db)));
  // Reading notes is a paid model call: the paid-enrichment switch and the team's spend limits apply too. The run
  // holds its cap before the first read (at most what is left today and this month, so a small daily limit still
  // reads the notes it can afford) and gives the hold back once every read's cost is saved.
  let hold: string | null = null;
  if (cap > 0) {
    const r = await reserveModelSpend(db, "call_intel", cap, 0.001);
    if ("blocked" in r) {
      report.blocked = r.blocked;
      log(`call intel: not reading notes: ${r.blocked}`);
      cap = 0;
    } else {
      if (r.usd < cap) log(`call intel: run limited to $${r.usd}, what is left under the spend limits`);
      cap = r.usd;
      hold = r.id;
    }
  }
  const textById = new Map(items.map((it) => [`${it.source}|${it.sourceId}`, it]));
  let pendingQ = db.selectFrom("call_extractions").select(["id", "source", "source_id"]).where("status", "=", "pending");
  if (opts.sources?.length) pendingQ = pendingQ.where("source", "in", opts.sources);
  const pending = await pendingQ.orderBy("occurred_at", "desc").execute();
  const inWindow = pending.filter((p) => textById.has(`${p.source}|${p.source_id}`));
  const queue = inWindow.slice(0, opts.limit ?? inWindow.length);
  report.pending = pending.length - queue.length; // outside this run's fetch window or limit
  let next = 0;
  const worker = async () => {
    while (next < queue.length && report.usd < cap) {
      const p = queue[next++];
      const it = textById.get(`${p.source}|${p.source_id}`)!;
      let r = await extractOne(graphed, it);
      if ("error" in r) { const again = await extractOne(graphed, it); again.usd += r.usd; r = again; } // one retry: malformed or cut-off JSON
      report.usd += r.usd;
      if ("result" in r) {
        report.extracted++;
        await db.updateTable("call_extractions").set({ status: "done", result: JSON.stringify(r.result), error: null, model: MODEL, usd: sql<string>`coalesce(usd, 0) + ${r.usd}`, extracted_at: new Date() }).where("id", "=", p.id).execute();
      } else {
        report.failed++;
        await db.updateTable("call_extractions").set({ status: "failed", error: r.error, model: MODEL, usd: sql<string>`coalesce(usd, 0) + ${r.usd}`, extracted_at: new Date() }).where("id", "=", p.id).execute();
      }
      if ((report.extracted + report.failed) % 100 === 0) log(`call intel: ${report.extracted} extracted, ${report.failed} failed, $${report.usd.toFixed(3)}`);
    }
  };
  try {
    if (cap > 0) await Promise.all(Array.from({ length: opts.concurrency ?? 6 }, worker));
  } finally {
    if (hold) await releaseModelSpend(db, hold);
  }
  report.pending += queue.length - report.extracted - report.failed;
  if (report.usd >= cap) log(`call intel: stopped at the $${Math.max(cap, 0).toFixed(2)} cap for this run/month (month cap $${monthCap})`);
  // Failed rows retry on the next run.
  await sql`update call_extractions set status = 'pending' where status = 'failed' and extracted_at < now() - interval '12 hours'`.execute(db);

  Object.assign(report, await rollupCallIntel(db, log));
  return report;
}

/**
 * HubSpot company ids of accounts added from sales calls whose notes haven't all been read: no extraction links to
 * them yet, or one is still pending / failed. Their whole history is fetched (see fetchTexts) so a company we just
 * added is read on this schedule instead of waiting for a manual --all-notes backfill. Drops out once everything is read.
 */
export async function salesCallBackfillCompanies(db: DB): Promise<string[]> {
  const r = await sql<{ id: string }>`
    select a.crm_company_id as id from accounts a
    where a.tam_source = ${SALES_CALL_SOURCE} and a.tam_status = 'active' and a.crm_company_id is not null
      and (not exists (select 1 from call_extractions e where a.id = any(e.account_ids))
        or exists (select 1 from call_extractions e where a.id = any(e.account_ids) and e.status in ('pending', 'failed')))`.execute(db);
  return r.rows.map((x) => x.id);
}

// ---- account matching -------------------------------------------------------------------------------

type AccountIndex = { byCompany: Map<string, string[]>; byDomain: Map<string, string[]>; hosted: Set<string> };

async function buildAccountIndex(db: DB): Promise<AccountIndex> {
  const rows = await db.selectFrom("accounts").select(["id", "domain", "aliases", "crm_company_id", "hosted_store"]).execute();
  const idx: AccountIndex = { byCompany: new Map(), byDomain: new Map(), hosted: new Set() };
  const push = (m: Map<string, string[]>, k: string, v: string) => m.set(k, [...(m.get(k) ?? []), v]);
  for (const a of rows) {
    if (a.crm_company_id) push(idx.byCompany, a.crm_company_id, String(a.id));
    push(idx.byDomain, a.domain, String(a.id));
    for (const al of a.aliases ?? []) push(idx.byDomain, al, String(a.id));
  }
  return idx;
}

function resolveAccounts(idx: AccountIndex, companies: TextItem["companies"]): string[] {
  const out = new Set<string>();
  for (const c of companies) {
    idx.byCompany.get(c.id)?.forEach((id) => out.add(id));
    for (const d of companyDomains(c)) idx.byDomain.get(d)?.forEach((id) => out.add(id));
  }
  return [...out];
}

// ---- rollup -----------------------------------------------------------------------------------------

/** A stated date (renewal or revisit) → a date: the first such month on/after the note's month when no year is given. */
export function resolveRenewal(r: { year?: number | null; month?: number | null; day?: number | null } | null | undefined, at: number): string | null {
  if (!r?.month) return null;
  const said = new Date(at);
  let year = r.year ?? said.getUTCFullYear();
  if (!r.year && r.month < said.getUTCMonth() + 1) year++;
  const day = Math.min(r.day ?? 1, 28);
  return `${year}-${String(r.month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export interface AccountCallIntel {
  tool: string | null; toolAt: string | null; renewal: string | null; basis: "stated" | "estimated" | null;
  evaluating: string[]; pains: string[]; painTags: PainTag[]; trigger: string | null; quote: string | null; lastAt: string | null;
}

// Notes spell vendors loosely (transcription, typos, "X Inc"); competitor names and aliases come from
// clients/company.json (matchTool), and the alternatives below cover doing it themselves or outsourcing it.
const ALTERNATIVE_WORDS: [RegExp, string][] = [
  [/^(manual|by hand|spreadsheets?|themselves|diy)$/, "manual"],
  [/^(in[- ]?house|in[- ]?house team|internal team)$/, "in_house"],
  [/^(agency|an agency|their agency|freelancers?|consultants?|outsourced)$/, "agency"],
];
export function canonicalTool(raw: string | null | undefined): string {
  const n = (raw ?? "").trim().toLowerCase().replace(/[.,]/g, "").replace(/_/g, " ").replace(/\s+(inc|llc|ltd|hq)$/, "");
  const alt = ALTERNATIVE_WORDS.find(([re]) => re.test(n))?.[1];
  if (alt && isToolSlug(alt)) return alt;
  const hit = matchTool(n);
  if (hit && isToolSlug(hit)) return hit;
  const slug = n.replace(/\s+/g, "_");
  return isToolSlug(slug) ? slug : n;
}

/** One account's rows (oldest → newest) → its call-intel columns. `fromLost` rows (a lost deal's tool) never set the call date or pains. Exported for tests. */
export function rollupAccount(rows: { at: number; r: Extract; fromLost?: boolean }[], now = Date.now()): AccountCallIntel {
  const out: AccountCallIntel = { tool: null, toolAt: null, renewal: null, basis: null, evaluating: [], pains: [], painTags: [], trigger: null, quote: null, lastAt: null };
  const useful = rows.filter((x) => x.r.about_prospect).sort((a, b) => a.at - b.at);
  if (!useful.length) return out;
  const calls = useful.filter((x) => !x.fromLost);
  out.lastAt = calls.length ? ymd(calls[calls.length - 1].at) : null;
  // Current tool: the latest using/chose, unless a later note says they left it.
  let cur: { tool: string; at: number } | null = null;
  let stated: { date: string; tool: string | null } | null = null;
  const evaluating = new Map<string, number>();
  for (const { at, r } of useful) {
    for (const t of r.tools) {
      const name = t.tool === "other" ? canonicalTool(t.other_name) : t.tool;
      if (!name) continue;
      if ((t.relation === "using" || t.relation === "chose") && t.tool !== "other") cur = { tool: t.tool, at };
      if ((t.relation === "left" || t.relation === "tried") && cur?.tool === t.tool) cur = null;
      if (t.relation === "evaluating" && at > now - 548 * DAY) evaluating.set(name, at);
    }
    const d = resolveRenewal(r.renewal, at);
    if (d) stated = { date: d, tool: cur?.tool ?? null };
  }
  if (cur) { out.tool = cur.tool; out.toolAt = ymd(cur.at); }
  if (stated) { out.renewal = stated.date; out.basis = "stated"; }
  else if (cur && !["manual", "in_house", "agency"].includes(cur.tool)) { out.renewal = ymd(cur.at); out.basis = "estimated"; }
  out.evaluating = [...evaluating.entries()].sort((a, b) => b[1] - a[1]).map(([n]) => n).filter((n) => n !== out.tool);
  const newest = [...calls].reverse();
  out.pains = [...new Set(newest.flatMap((x) => x.r.pains.map((p) => p.trim()).filter(Boolean)))].slice(0, 4);
  // Pain tags: most-mentioned first, ties to the most recent.
  const tagCount = new Map<PainTag, { n: number; at: number }>();
  for (const x of calls) for (const t of x.r.pain_tags ?? []) tagCount.set(t, { n: (tagCount.get(t)?.n ?? 0) + 1, at: Math.max(tagCount.get(t)?.at ?? 0, x.at) });
  out.painTags = [...tagCount.entries()].sort((a, b) => b[1].n - a[1].n || b[1].at - a[1].at).map(([t]) => t).slice(0, 6);
  out.trigger = newest.find((x) => x.r.trigger)?.r.trigger ?? null;
  out.quote = newest.find((x) => x.r.quote)?.r.quote ?? null;
  return out;
}

export interface AccountLost {
  reason: LostReason; detail: string | null; rep: string | null; differs: boolean | null; basis: string; to: string | null;
  at: string; revisit: string | null; revisitWhen: string | null;
}

/** An account's latest lost deal → its lost-reason columns. Exported for tests. */
export function rollupLost(rows: { at: number; r: LostStored }[]): AccountLost | null {
  const latest = [...rows].sort((a, b) => b.at - a.at)[0];
  if (!latest) return null;
  const { r, at } = latest;
  const rep = picklistReason(r.rep)?.reason ?? null;
  return {
    reason: r.real_reason, detail: r.detail ?? null, rep: r.rep ?? null,
    differs: rep ? LOST_REASON_GROUP[rep] !== LOST_REASON_GROUP[r.real_reason] : null,
    basis: r.evidence, to: r.lost_to ?? null, at: ymd(at), revisit: resolveRenewal(r.revisit, at), revisitWhen: r.revisit_when ?? null,
  };
}

/** A lost deal's real outcome as a tool row (they chose X / kept doing it by hand / with an agency), dated at the loss.
 * When they renewed or chose a vendor and gave a date to come back ("when their contract comes up in March"), that date is
 * the vendor's renewal as they stated it. */
export function lostToolRow(r: LostStored): Extract | null {
  const to = r.lost_to ? canonicalTool(r.lost_to) : null;
  const competitor = LOST_REASON_GROUP[r.real_reason] === "competitor";
  const tool = r.real_reason === "in_house" ? "manual" : r.real_reason === "agency_or_firm" ? "agency" : competitor ? to : null;
  if (!tool || !isToolSlug(tool) || tool === "other") return null;
  const renewal = competitor && r.revisit?.month ? r.revisit : null;
  return { about_prospect: true, tools: [{ tool: tool as Extract["tools"][number]["tool"], relation: "chose" }], renewal, pains: [], pain_tags: [], trigger: null, quote: null };
}

export async function rollupCallIntel(db: DB, log: (m: string) => void = () => {}): Promise<Pick<CallIntelReport, "accounts" | "tools" | "statedRenewals" | "lost" | "painTags" | "techObservations">> {
  // Rows waiting for a re-read (pending after a prompt bump) still count with their previous result.
  const rows = await db.selectFrom("call_extractions").select(["source", "account_ids", "occurred_at", "result"]).where("result", "is not", null).where("status", "in", ["done", "pending", "failed"]).execute();
  const byAccount = new Map<string, { at: number; r: Extract; fromLost?: boolean }[]>();
  const lostByAccount = new Map<string, { at: number; r: LostStored }[]>();
  for (const row of rows) {
    const at = new Date(row.occurred_at).getTime();
    if (isLost(row.source)) {
      const r = LostStoredSchema.safeParse(row.result);
      if (!r.success) continue;
      const toolRow = lostToolRow(r.data);
      for (const id of row.account_ids) {
        lostByAccount.set(String(id), [...(lostByAccount.get(String(id)) ?? []), { at, r: r.data }]);
        if (toolRow) byAccount.set(String(id), [...(byAccount.get(String(id)) ?? []), { at, r: toolRow, fromLost: true }]);
      }
      continue;
    }
    const r = ExtractSchema.safeParse(row.result);
    if (!r.success) continue;
    for (const id of row.account_ids) byAccount.set(String(id), [...(byAccount.get(String(id)) ?? []), { at, r: r.data }]);
  }
  const ids: string[] = [];
  const cols: Record<string, (string | null)[]> = {
    tool: [], toolAt: [], renewal: [], basis: [], evaluating: [], pains: [], tags: [], trigger: [], quote: [], lastAt: [],
    lReason: [], lDetail: [], lRep: [], lDiffers: [], lBasis: [], lTo: [], lAt: [], lRevisit: [], lWhen: [],
  };
  const tools: Record<string, number> = {};
  const lost = { accounts: 0, differs: 0, reasons: {} as Record<string, number> };
  const painTags: Record<string, number> = {};
  let stated = 0;
  const wantTech = new Map<string, { accountId: string; comp: string; day: string }>();
  for (const id of new Set([...byAccount.keys(), ...lostByAccount.keys()])) {
    const x = rollupAccount(byAccount.get(id) ?? []);
    const l = rollupLost(lostByAccount.get(id) ?? []);
    if (!x.lastAt && !x.tool && !l) continue;
    ids.push(id);
    cols.tool.push(x.tool); cols.toolAt.push(x.toolAt); cols.renewal.push(x.renewal); cols.basis.push(x.basis);
    cols.evaluating.push(x.evaluating.length ? JSON.stringify(x.evaluating) : null); cols.pains.push(x.pains.length ? JSON.stringify(x.pains) : null);
    cols.tags.push(x.painTags.length ? JSON.stringify(x.painTags) : null);
    cols.trigger.push(x.trigger); cols.quote.push(x.quote); cols.lastAt.push(x.lastAt);
    cols.lReason.push(l?.reason ?? null); cols.lDetail.push(l?.detail ?? null); cols.lRep.push(l?.rep ?? null);
    cols.lDiffers.push(l?.differs === null || l?.differs === undefined ? null : String(l.differs)); cols.lBasis.push(l?.basis ?? null);
    cols.lTo.push(l?.to ?? null); cols.lAt.push(l?.at ?? null); cols.lRevisit.push(l?.revisit ?? null); cols.lWhen.push(l?.revisitWhen ?? null);
    if (x.tool) tools[x.tool] = (tools[x.tool] ?? 0) + 1;
    if (x.basis === "stated") stated++;
    for (const t of x.painTags) painTags[t] = (painTags[t] ?? 0) + 1;
    if (l) { lost.accounts++; lost.reasons[l.reason] = (lost.reasons[l.reason] ?? 0) + 1; if (l.differs) lost.differs++; }
    if (x.tool && isCompetitor(x.tool)) wantTech.set(`${id}|${x.tool}|${x.toolAt}`, { accountId: id, comp: x.tool, day: x.toolAt! });
  }
  // Rewrite from scratch: accounts that no longer have call intel are cleared.
  await sql`update accounts set call_tool = null, call_tool_at = null, call_renewal = null, call_renewal_basis = null, call_evaluating = null,
    call_pains = null, call_pain_tags = null, call_trigger = null, call_quote = null, call_last_at = null,
    lost_reason = null, lost_reason_detail = null, lost_reason_rep = null, lost_reason_differs = null, lost_reason_basis = null,
    lost_reason_to = null, lost_reason_at = null, lost_revisit = null, lost_revisit_when = null
    where call_last_at is not null or call_tool is not null or lost_reason is not null`.execute(db);
  for (let i = 0; i < ids.length; i += 2000) {
    const s = (k: string) => cols[k].slice(i, i + 2000);
    await sql`update accounts a set call_tool = v.tool, call_tool_at = v.tool_at, call_renewal = v.renewal, call_renewal_basis = v.basis,
        call_evaluating = (select array_agg(x) from jsonb_array_elements_text(v.evaluating::jsonb) x),
        call_pains = (select array_agg(x) from jsonb_array_elements_text(v.pains::jsonb) x),
        call_pain_tags = (select array_agg(x) from jsonb_array_elements_text(v.tags::jsonb) x),
        call_trigger = v.trig, call_quote = v.quote, call_last_at = v.last_at,
        lost_reason = v.l_reason, lost_reason_detail = v.l_detail, lost_reason_rep = v.l_rep, lost_reason_differs = v.l_differs::boolean,
        lost_reason_basis = v.l_basis, lost_reason_to = v.l_to, lost_reason_at = v.l_at, lost_revisit = v.l_revisit, lost_revisit_when = v.l_when
      from unnest(${ids.slice(i, i + 2000)}::bigint[], ${s("tool")}::text[], ${s("toolAt")}::date[], ${s("renewal")}::date[], ${s("basis")}::text[],
        ${s("evaluating")}::text[], ${s("pains")}::text[], ${s("tags")}::text[], ${s("trigger")}::text[], ${s("quote")}::text[], ${s("lastAt")}::date[],
        ${s("lReason")}::text[], ${s("lDetail")}::text[], ${s("lRep")}::text[], ${s("lDiffers")}::text[], ${s("lBasis")}::text[],
        ${s("lTo")}::text[], ${s("lAt")}::date[], ${s("lRevisit")}::date[], ${s("lWhen")}::text[])
        as v(id, tool, tool_at, renewal, basis, evaluating, pains, tags, trig, quote, last_at,
          l_reason, l_detail, l_rep, l_differs, l_basis, l_to, l_at, l_revisit, l_when)
      where a.id = v.id`.execute(db);
  }

  // tech_<tool> observations, same add/retire pattern as crm-deals.ts.
  const existing = await db.selectFrom("observations").select(["id", "account_id", "field_key", sql<string>`to_char(event_date, 'YYYY-MM-DD')`.as("day")])
    .where("source_name", "=", SOURCE_NAME).where("status", "=", "active").execute();
  const have = new Set(existing.map((o) => `${o.account_id}|${o.field_key.slice(5)}|${o.day}`));
  const retire = existing.filter((o) => !wantTech.has(`${o.account_id}|${o.field_key.slice(5)}|${o.day}`));
  const add = [...wantTech.entries()].filter(([k]) => !have.has(k)).map(([, v]) => v);
  for (let i = 0; i < add.length; i += 2000) {
    await db.insertInto("observations").values(add.slice(i, i + 2000).map((t) => ({
      account_id: t.accountId, field_key: `tech_${t.comp}`, value: JSON.stringify("confirmed"), source_kind: "curated_import", source_name: SOURCE_NAME,
      precedence: PRECEDENCE, observed_at: new Date(`${t.day}T12:00:00Z`), event_date: t.day, date_basis: "event", confidence: "confirmed",
      method: "The prospect said they use or chose it on a sales call, or a lost deal's calls and rep notes show they went with it (call note / deal or contact summary / contact competitor field / lost-deal read)",
    }))).execute();
  }
  if (retire.length) await db.updateTable("observations").set({ status: "rejected" }).where("id", "in", retire.map((o) => o.id)).execute();
  const touched = [...new Set([...add.map((t) => t.accountId), ...retire.map((o) => o.account_id)])];
  for (let i = 0; i < touched.length; i += 5000) await refreshCurrent(db, touched.slice(i, i + 5000));

  const value = JSON.stringify({ at: new Date().toISOString(), accounts: ids.length, tools, stated, lost, painTags });
  await db.insertInto("app_settings").values({ key: "call_intel_sync", value }).onConflict((oc) => oc.column("key").doUpdateSet({ value, updated_at: new Date() })).execute();
  log(`call intel: ${ids.length} accounts, ${stated} stated renewals, tools ${JSON.stringify(tools)}, lost ${JSON.stringify(lost)}, pain tags ${JSON.stringify(painTags)}, tech +${add.length} −${retire.length}`);
  return { accounts: ids.length, tools, statedRenewals: stated, lost, painTags, techObservations: { added: add.length, retired: retire.length } };
}
