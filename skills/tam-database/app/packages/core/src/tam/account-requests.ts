import { sql, type Kysely } from "kysely";
import { z } from "zod";
import type { Graphed } from "@graphed-inc/sdk";
import type { Database } from "../db/types";
import { GROUPS, type Group, type ParsedObservation } from "./adapters";
import { approveJob, markParsed, planEnrichment, releaseModelSpend, reserveModelSpend, runAdhoc, runJob, writeObservations, type AdhocOutcome } from "./enrichment";
import { COLUMN_FIELDS, FIELD_BY_KEY } from "./fields";
import { normalizeDomain } from "./normalize";
import { extractSocialLinks, fetchHomepage } from "./social";
import { hcf, hubspotSchema, loadHubspotFields, hf } from "./hubspot";
import { company, competitorPatterns, competitors } from "./company";

// Self-serve, one-account enrichment from a typed request: any teammate can enrich one account at a time.
//
//   1. plan     a small model maps the request onto the capability menu below
//               (keyword fallback if the model is unavailable); nothing is bought yet
//   2. free     HubSpot record via the warehouse, own homepage scan, Apollo people search
//   3. paid     field groups through the normal planner (cheapest provider per group,
//               cached/fresh values reused), contacts via Apollo match, open questions
//               via a web-grounded answer — every paid call under this request's cap and
//               the global kill switch + daily/monthly limits
//   4. record   observations with provenance → current values; contacts → contacts table
//
// Runs in the dashboard process after the request is saved; the page polls its status.

type DB = Kysely<Database>;

export const PER_REQUEST_CAP_USD = 0.25;
export const STANDING_APPROVAL =
  `Standing approval for self-serve account enrichment: one account per request, each capped at $${PER_REQUEST_CAP_USD.toFixed(2)}, inside the team's daily and monthly limits.`;
const PLANNER_MODEL = "anthropic/claude-haiku-5.5";
const HAIKU_USD_PER_TOKEN = { in: 1e-6, out: 5e-6 };
const HUBSPOT_SCHEMA = hubspotSchema();
const MATCH_USD = 0.0092; // apollo:people.bulk_match, per person
const ANSWER_USD = 0.00575; // exa:answer, per answer
const PLANNER_MAX_USD = 0.02; // one Haiku planning call, worst case

/** Competitor names for the menu ("RivalCo / OtherCo / ..."), from clients/company.json. */
function competitorList(): string {
  const names = competitors().map((c) => c.name);
  return names.length ? names.slice(0, 6).join(" / ") : "competitors";
}

/** What a request can ask for, shown to the planner and to teammates. */
export const CAPABILITIES = [
  { key: "hubspot", label: "HubSpot record", cost: "free", what: "HubSpot company ID, lifecycle stage, HubSpot's revenue and headcount, LinkedIn page" },
  { key: "socials", label: "Website links", cost: "free", what: "Instagram and LinkedIn links from the company's own homepage" },
  { key: "revenue", label: GROUPS.revenue.label, cost: "~1¢", what: "annual revenue estimate (Shopify analyzer for Shopify stores, Apollo for SaaS/B2B)" },
  { key: "firmographics", label: GROUPS.firmographics.label, cost: "~1¢", what: "employee count, LinkedIn page, founded year (Apollo)" },
  { key: "brand_age", label: GROUPS.brand_age.label, cost: "~1¢", what: "when the store/brand started" },
  { key: "international", label: GROUPS.international.label, cost: "~1¢", what: "currency selector, localized markets (Shopify stores only)" },
  { key: "competitor_tech", label: "Competitor tech", cost: "~1.4¢", get what() { return `${competitorList()} seen on the site (a website scan; tools that run only on the back end are often invisible)`; } },
  { key: "marketplace", label: GROUPS.marketplace.label, cost: "~0.1¢", what: "Amazon storefront or product pages" },
  { key: "social", label: GROUPS.social.label, cost: "~0.2¢", what: "Instagram follower count (needs the Instagram link, which the free website check finds)" },
  { key: "contacts", label: "Key contacts", cost: "~1¢ per person", what: "named people by title with LinkedIn and work email (Apollo)" },
  { key: "research", label: "Web research", cost: "~0.6¢ per question", what: "any other question, answered from the web with citations (funding, news, what they sell, where they operate…)" },
] as const;

const PlanSchema = z.object({
  groups: z.array(z.enum(Object.keys(GROUPS) as [Group, ...Group[]])).default([]),
  refresh: z.boolean().default(false),
  contacts: z.object({ titles: z.array(z.string().min(2).max(60)).min(1).max(8), limit: z.number().int().min(1).max(5).default(3) }).nullable().default(null),
  research: z.array(z.string().min(5).max(300)).max(2).default([]),
  reply: z.string().max(300).default(""),
});
export type RequestPlan = z.infer<typeof PlanSchema>;

/** Titles that usually own the decision (clients/company.json buyer_titles). */
function buyerTitles(): string[] {
  const t = company().buyer_titles ?? [];
  return t.length ? t.slice(0, 8) : ["Founder", "CEO", "COO", "VP", "Head of", "Director"];
}
const escapeRe = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Deterministic fallback when the planner model is unavailable or returns junk. */
export function keywordPlan(text: string, account: { name: string | null; domain: string }): RequestPlan {
  const t = text.toLowerCase();
  const groups = new Set<Group>();
  if (/revenue|sales|\barr\b|how big|size/.test(t)) groups.add("revenue");
  if (/employee|headcount|staff|founded|linkedin/.test(t)) groups.add("firmographics");
  if (/\bage\b|how old|launch|started|founded/.test(t)) groups.add("brand_age");
  if (Object.values(competitorPatterns()).some((re) => re.test(t)) || /tech stack|competitor|what (tools?|software) (do )?they use/.test(t)) groups.add("competitor_tech");
  if (/amazon|marketplace/.test(t)) groups.add("marketplace");
  if (/currenc|international|global|ship(s|ping)? (to|abroad)/.test(t)) groups.add("international");
  const titleWords = buyerTitles().map((x) => escapeRe(x.toLowerCase())).join("|");
  const wantsPeople = new RegExp(`\\b(contact|who|people|person|decision.?maker|founder|ceo|vp|head of|${titleWords})\\b`).test(t);
  const covered = groups.size > 0 || wantsPeople || /instagram|social|hubspot|link/.test(t);
  return {
    groups: [...groups],
    refresh: /refresh|update|latest|re-?check/.test(t),
    contacts: wantsPeople ? { titles: /founder|ceo/.test(t) ? ["Founder", "CEO", "COO"] : buyerTitles(), limit: 3 } : null,
    research: covered ? [] : [`${text.trim()} (company: ${account.name ?? account.domain}, website ${account.domain})`],
    reply: "",
  };
}

async function modelPlan(graphed: Graphed, text: string, account: Record<string, unknown>): Promise<{ plan: RequestPlan; usd: number } | { error: string }> {
  if (!graphed.isConfigured()) return { error: "Graphed runtime not configured" };
  const known = COLUMN_FIELDS.filter((f) => account[f.column] !== null && account[f.column] !== undefined && account[f.column] !== "")
    .map((f) => `${f.label}: ${JSON.stringify(account[f.column])}`)
    .join("\n");
  const system = `You turn a sales teammate's request about ONE company into an enrichment plan. Reply with JSON only:
{"groups": [...], "refresh": bool, "contacts": {"titles": [...], "limit": 1-5} | null, "research": ["..."], "reply": "one short sentence saying what you will look up"}
groups (paid, cheapest provider picked automatically) — use only these keys:
${CAPABILITIES.filter((c) => c.key in GROUPS).map((c) => `- ${c.key}: ${c.what} (${c.cost})`).join("\n")}
contacts: only when they ask for people; titles = job titles to search (e.g. ${buyerTitles().slice(0, 3).join(", ")}). limit defaults to 3.
research: at most 2 self-contained web questions, ONLY for things the groups and contacts can't answer. Name the company and its website in each question.
refresh: true only if they explicitly ask to re-check or update something already known.
A revenue band is not a dollar figure: if they ask about revenue and "Estimated annual revenue (USD)" is not already known, include "revenue".
HubSpot and the homepage links were already checked for free (results are in "Already known"); don't plan them. Never invent capabilities. Prefer the fewest paid steps that answer the request.`;
  const user = `Company: ${account.name ?? account.domain} (${account.domain}), segment ${account.tam_segment ?? "unknown"}, platform ${account.platform ?? "unknown"}.
Already known:
${known || "(nothing)"}

Request: ${text}`;
  try {
    const res = await fetch(graphed.openRouter.chatCompletionsUrl(), {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${graphed.token}` },
      body: JSON.stringify({ model: PLANNER_MODEL, temperature: 0, max_tokens: 500, response_format: { type: "json_object" }, messages: [{ role: "system", content: system }, { role: "user", content: user }] }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) return { error: `planner HTTP ${res.status}: ${(await res.text()).slice(0, 200)}` };
    const body = (await res.json()) as { choices?: { message?: { content?: string } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } };
    const raw = body.choices?.[0]?.message?.content ?? "";
    const parsed = PlanSchema.safeParse(JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)));
    if (!parsed.success) return { error: `planner output rejected: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ").slice(0, 300)} — raw: ${raw.slice(0, 300)}` };
    const usd = (body.usage?.prompt_tokens ?? 0) * HAIKU_USD_PER_TOKEN.in + (body.usage?.completion_tokens ?? 0) * HAIKU_USD_PER_TOKEN.out;
    return { plan: parsed.data, usd };
  } catch (e) {
    return { error: `planner failed: ${(e as Error).message.slice(0, 200)}` };
  }
}

/** Worst-case paid spend for a plan, before cached/fresh values are subtracted. */
function worstCase(plan: RequestPlan): number {
  return plan.groups.length * 0.0207 + (plan.contacts ? plan.contacts.limit * MATCH_USD : 0) + plan.research.length * ANSWER_USD;
}

export interface StepResult {
  step: string;
  status: "done" | "nothing_found" | "skipped" | "blocked" | "failed";
  found: string[];
  costUsd: number;
  note?: string;
}

// ---- free steps ---------------------------------------------------------------

function bucketEmployees(n: number): string {
  const bands: [number, string][] = [[10, "1-10"], [50, "11-50"], [200, "51-200"], [500, "201-500"], [1000, "501-1,000"], [5000, "1,001-5,000"], [10000, "5,001-10,000"]];
  for (const [max, label] of bands) if (n <= max) return label;
  return "10,001+";
}

/** A vendor enrichment status (clients/hubspot.json fields.enrich_status) that says the firmographics were filled in. */
const isEnriched = (v: string | null) => /^(enriched|complete(d)?|success(ful)?|true|yes)$/i.test((v ?? "").trim());

async function hubspotStep(db: DB, graphed: Graphed, accountId: string, domain: string): Promise<StepResult> {
  const step = "HubSpot record";
  if (!graphed.isConfigured()) return { step, status: "skipped", found: [], costUsd: 0, note: "warehouse not configured here" };
  type Row = { hs_id: string; name: string | null; rev: number | null; emp: number | null; li: string | null; stage: string | null; dom: string | null; web: string | null; add_doms: string | null; enriched: string | null; modified: string | null };
  await loadHubspotFields(graphed);
  const { results } = await graphed.warehouse.query<Row>(
    `select toString(id) as hs_id, property_name as name, property_annualrevenue as rev, property_numberofemployees as emp,
       property_linkedin_company_page as li, property_lifecyclestage as stage, property_domain as dom, property_website as web,
       ${hf("company", "property_hs_additional_domains")} as add_doms, ${hcf("company", "enrich_status")} as enriched, toString(property_hs_lastmodifieddate) as modified
     from ${HUBSPOT_SCHEMA}.company
     where coalesce(_fivetran_deleted, false) = false
       and (lower(property_domain) = %(d)s or positionCaseInsensitive(coalesce(property_website, ''), %(d)s) > 0
            or positionCaseInsensitive(coalesce(${hf("company", "property_hs_additional_domains")}, ''), %(d)s) > 0)
     limit 25`,
    { d: domain },
  );
  const same = (raw: string | null) => { const n = normalizeDomain(raw); return n.ok && n.domain === domain; };
  const rows = results.filter((r) => same(r.dom) || same(r.web) || (r.add_doms ?? "").split(";").some(same));
  if (!rows.length) return { step, status: "nothing_found", found: [], costUsd: 0, note: "no HubSpot company with this domain" };
  rows.sort((x, y) => Number(isEnriched(y.enriched)) - Number(isEnriched(x.enriched)) || (y.modified ?? "").localeCompare(x.modified ?? ""));
  const r = rows[0];
  const method = `HubSpot company ${r.hs_id} via warehouse${isEnriched(r.enriched) ? " (vendor-enriched)" : ""}`;
  const obs: ParsedObservation[] = [{ field: "crm_company_id", value: r.hs_id, confidence: "confirmed", method }];
  // Custom stages arrive as numeric ids with no label table in the warehouse — only standard stages are written.
  const stage = r.stage ? LIFECYCLE[r.stage] : undefined;
  if (stage) obs.push({ field: "crm_status", value: stage, confidence: "reported", method: `${method}; lifecyclestage` });
  if (r.rev && Number(r.rev) > 0) obs.push({ field: "revenue_annual_usd", value: Math.round(Number(r.rev)), confidence: "estimate", method: `${method}; annualrevenue` });
  if (r.emp && Number(r.emp) > 0) obs.push({ field: "employee_range", value: bucketEmployees(Number(r.emp)), confidence: "estimate", method: `${method}; numberofemployees`, evidence: { numberofemployees: r.emp } });
  if (r.li && /^https?:\/\/([a-z0-9-]+\.)?linkedin\.com\/company\/[^\s"'<>]+$/i.test(r.li.trim())) obs.push({ field: "linkedin_url", value: r.li.trim(), confidence: "likely", method: `${method}; linkedin_company_page` });
  // bulk_export precedence: never outranks the curated sheet or a paid provider on the same field.
  await writeObservations(db, null, accountId, "hubspot", { observations: obs }, "bulk_export");
  return { step, status: "done", found: [`HubSpot company ${r.hs_id}${rows.length > 1 ? ` (best of ${rows.length} records)` : ""}`], costUsd: 0 };
}

const LIFECYCLE: Record<string, string> = {
  subscriber: "Subscriber", lead: "Lead", marketingqualifiedlead: "MQL", salesqualifiedlead: "SQL",
  opportunity: "Opportunity", customer: "Customer", evangelist: "Evangelist", other: "Other",
};

async function homepageStep(db: DB, accountId: string, domain: string, name: string | null): Promise<StepResult> {
  const step = "Website links";
  const page = await fetchHomepage(domain);
  if (!page.ok) return { step, status: page.reason === "bot_wall" ? "nothing_found" : "failed", found: [], costUsd: 0, note: page.detail };
  const html = page.html;
  const links = extractSocialLinks(html, [domain, name ?? ""]);
  const obs: ParsedObservation[] = [];
  const method = (inFooter: boolean) => `own homepage scan of https://${domain}${inFooter ? " (footer link)" : ""}`;
  if (links.instagram) obs.push({ field: "instagram_url", value: links.instagram.url, confidence: "likely", method: method(links.instagram.inFooter) });
  if (links.linkedin) obs.push({ field: "linkedin_url", value: links.linkedin.url, confidence: "likely", method: method(links.linkedin.inFooter) });
  if (!obs.length) return { step, status: "nothing_found", found: [], costUsd: 0, note: "no Instagram or LinkedIn link on the homepage" };
  await writeObservations(db, null, accountId, "homepage_scan", { observations: obs });
  return { step, status: "done", found: obs.map((o) => `${FIELD_BY_KEY.get(o.field)?.label}: ${String(o.value)}`), costUsd: 0 };
}

// ---- contacts & research -----------------------------------------------------

/** founder | buyer (a clients/company.json buyer title) | other. */
function roleBucket(title: string): string {
  const t = title.toLowerCase();
  if (/founder|ceo|owner|president/.test(t)) return "founder";
  if ((company().buyer_titles ?? []).some((b) => t.includes(b.toLowerCase()))) return "buyer";
  return "other";
}

const succeeded = (o: AdhocOutcome): o is Extract<AdhocOutcome, { status: "fresh" | "cached" }> => o.status === "fresh" || o.status === "cached";

type ApolloPerson = { id?: string; first_name?: string | null; last_name?: string | null; name?: string | null; title?: string | null; linkedin_url?: string | null; email?: string | null; email_status?: string | null };

async function contactsStep(db: DB, graphed: Graphed, jobId: string, accountId: string, domain: string, want: NonNullable<RequestPlan["contacts"]>): Promise<StepResult> {
  const step = "Key contacts";
  const search = await runAdhoc(db, graphed.tools, jobId, {
    accountId, adapter: "apollo_people_search", toolId: "apollo:people.search", estUsd: 0, maxUsd: 0, freshnessDays: 30,
    input: { organizationDomains: [domain], titles: want.titles, includeSimilarTitles: true, perPage: 10 },
  });
  if (!succeeded(search)) return { step, status: search.status, found: [], costUsd: 0, note: search.reason };
  const people = (((Array.isArray(search.result) ? search.result[0] : search.result) as { people?: ApolloPerson[] })?.people ?? []).filter((p) => p.id);
  await markParsed(db, search.runId, { answered: [], observations: 0, notes: [`${people.length} people found`] });
  if (!people.length) return { step, status: "nothing_found", found: [], costUsd: 0, note: `no ${want.titles.join(" / ")} found in Apollo` };
  // Apollo only reveals an email for people it has one for — prefer them.
  const pick = [...people].sort((x, y) => Number(!!(y as { has_email?: boolean }).has_email) - Number(!!(x as { has_email?: boolean }).has_email)).slice(0, want.limit);
  const match = await runAdhoc(db, graphed.tools, jobId, {
    accountId, adapter: "apollo_people_match", toolId: "apollo:people.bulk_match", estUsd: MATCH_USD * pick.length, maxUsd: MATCH_USD * pick.length, freshnessDays: 90,
    input: { details: pick.map((p) => ({ id: p.id })) },
  });
  if (!succeeded(match)) {
    return { step, status: match.status, found: pick.map((p) => `${p.first_name ?? "?"} — ${p.title ?? ""} (name/email not purchased)`), costUsd: 0, note: match.reason };
  }
  const body = (Array.isArray(match.result) ? match.result[0] : match.result) as { matches?: (ApolloPerson | null)[] };
  const matched = (body?.matches ?? []).filter((m): m is ApolloPerson => !!m);
  const found: string[] = [];
  for (const m of matched) {
    const fullName = m.name ?? [m.first_name, m.last_name].filter(Boolean).join(" ") ?? null;
    const row = { account_id: accountId, full_name: fullName || null, title: m.title ?? null, role_bucket: roleBucket(m.title ?? ""), work_email: m.email ?? null, linkedin_url: m.linkedin_url ?? null, source: "apollo:people.bulk_match", provider_run_id: match.runId, email_status: m.email_status ?? null };
    if (row.linkedin_url) {
      await db.insertInto("contacts").values(row).onConflict((oc) => oc.columns(["account_id", "linkedin_url"]).where("linkedin_url", "is not", null).doUpdateSet({ ...row, updated_at: sql`now()` })).execute();
    } else if (row.full_name) {
      const existing = await db.selectFrom("contacts").select("id").where("account_id", "=", accountId).where("full_name", "=", row.full_name).where("linkedin_url", "is", null).executeTakeFirst();
      if (existing) await db.updateTable("contacts").set({ ...row, updated_at: sql`now()` }).where("id", "=", existing.id).execute();
      else await db.insertInto("contacts").values(row).execute();
    }
    found.push(`${row.full_name ?? "Unnamed"} — ${row.title ?? "no title"}${row.work_email ? ` · ${row.work_email}` : ""}`);
  }
  await markParsed(db, match.runId, { answered: [], observations: 0, notes: [`${matched.length} contacts saved`] });
  return { step, status: matched.length ? "done" : "nothing_found", found, costUsd: match.billedUsd ?? MATCH_USD * pick.length };
}

async function researchStep(db: DB, graphed: Graphed, jobId: string, accountId: string, question: string): Promise<StepResult> {
  const step = "Web research";
  const run = await runAdhoc(db, graphed.tools, jobId, { accountId, adapter: "exa_answer", toolId: "exa:answer", estUsd: ANSWER_USD, maxUsd: ANSWER_USD, freshnessDays: 30, input: { query: question } });
  if (!succeeded(run)) return { step, status: run.status, found: [], costUsd: 0, note: run.reason };
  const body = (Array.isArray(run.result) ? run.result[0] : run.result) as { answer?: unknown; citations?: { url?: string; title?: string | null }[] };
  const answer = typeof body?.answer === "string" ? body.answer : body?.answer ? JSON.stringify(body.answer) : "";
  const citations = (body?.citations ?? []).filter((c) => c.url).slice(0, 5).map((c) => ({ url: c.url!, title: c.title ?? null }));
  if (!answer) {
    await markParsed(db, run.runId, { answered: [], observations: 0, notes: ["empty answer"] });
    return { step, status: "nothing_found", found: [], costUsd: run.billedUsd ?? ANSWER_USD, note: "no answer found" };
  }
  const written = await writeObservations(db, run.runId, accountId, "exa:answer", {
    observations: [{ field: "research_answer", value: { question, answer, citations }, confidence: "reported", method: "Exa web answer (cited web text, not human-verified)", sourceUrl: citations[0]?.url ?? null }],
  });
  await markParsed(db, run.runId, { answered: [], observations: written, notes: [] });
  return { step, status: "done", found: [answer.length > 220 ? `${answer.slice(0, 220)}…` : answer], costUsd: run.status === "cached" ? 0 : run.billedUsd ?? ANSWER_USD };
}

// ---- orchestration ---------------------------------------------------------------

/** Budget refusals in words a teammate can act on. */
function plainReason(note: string | undefined): string | undefined {
  if (!note) return note;
  if (/paid enrichment is disabled/.test(note)) return "Paid lookups are switched off right now (admin setting). Nothing was bought.";
  if (/daily limit/.test(note)) return "The team's daily enrichment budget is used up. Try again tomorrow.";
  if (/monthly limit/.test(note)) return "The team's monthly enrichment budget is used up. Ask an admin to raise it.";
  if (/job cap/.test(note)) return `This request reached its ${"$"}${PER_REQUEST_CAP_USD.toFixed(2)} cap. Ask for less at once.`;
  return note;
}

function snapshot(a: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of COLUMN_FIELDS) out[f.key] = JSON.stringify(a[f.column] ?? null);
  out.competitor_tech = JSON.stringify(a.competitor_tech ?? {});
  return out;
}

/** Saves a request; the caller starts processAccountRequest without awaiting it. */
export async function createAccountRequest(db: DB, accountId: string, text: string, by: string): Promise<string> {
  const running = await db.selectFrom("refresh_requests").select("id").where(sql<boolean>`${accountId}::bigint = any(account_ids)`).where("status", "in", ["queued", "running"]).where("created_at", ">", sql<Date>`now() - interval '15 minutes'`).executeTakeFirst();
  if (running) throw new Error(`Request #${running.id} is still running for this account — wait for it to finish.`);
  const row = await db.insertInto("refresh_requests").values({ account_ids: [accountId], fields: [], requested_by: by, note: null, request_text: text, status: "queued" }).returning("id").executeTakeFirstOrThrow();
  return row.id;
}

export async function processAccountRequest(db: DB, graphed: Graphed, requestId: string): Promise<void> {
  const req = await db.selectFrom("refresh_requests").selectAll().where("id", "=", requestId).executeTakeFirstOrThrow();
  const accountId = req.account_ids[0];
  const text = req.request_text ?? "";
  await db.updateTable("refresh_requests").set({ status: "running", started_at: new Date() }).where("id", "=", requestId).execute();
  let plannerHold: string | null = null;
  try {
    const before = (await db.selectFrom("accounts").selectAll().where("id", "=", accountId).executeTakeFirstOrThrow()) as unknown as Record<string, unknown>;
    const domain = String(before.domain);

    const steps: StepResult[] = [];
    const guard = async (step: string, fn: () => Promise<StepResult>) => {
      try {
        steps.push(await fn());
      } catch (e) {
        steps.push({ step, status: "failed", found: [], costUsd: 0, note: (e as Error).message.slice(0, 300) });
      }
    };
    await guard("HubSpot record", () => hubspotStep(db, graphed, accountId, domain));
    await guard("Website links", () => homepageStep(db, accountId, domain, before.name as string | null));
    // Plan against what we know now, so nothing the free sources just filled gets bought.
    const known = (await db.selectFrom("accounts").selectAll().where("id", "=", accountId).executeTakeFirstOrThrow()) as unknown as Record<string, unknown>;
    // The planner is a paid model call: it holds its worst case under the same switch and spend limits as everything
    // else before it runs (blocked → free keyword plan). The hold is given back once llmUsd is saved below; a failed
    // request keeps it until it expires, since its cost is not saved.
    const hold = await reserveModelSpend(db, "request_planner", PLANNER_MAX_USD, PLANNER_MAX_USD);
    if ("id" in hold) plannerHold = hold.id;
    const modeled = "blocked" in hold ? { error: hold.blocked } : await modelPlan(graphed, text, known);
    const plan = "plan" in modeled ? modeled.plan : keywordPlan(text, { name: before.name as string | null, domain });
    const llmUsd = "usd" in modeled ? modeled.usd : 0;
    await db.updateTable("refresh_requests").set({ plan: JSON.stringify({ ...plan, planner: "plan" in modeled ? PLANNER_MODEL : "keywords", ...("error" in modeled ? { planner_error: modeled.error } : {}) }), est_usd: String(Math.round(worstCase(plan) * 10000) / 10000), fields: plan.groups }).where("id", "=", requestId).execute();

    // One job per request: its cap bounds every paid call below.
    let jobId: string;
    if (plan.groups.length) {
      jobId = (await planEnrichment(db, { accountIds: [accountId], groups: plan.groups, createdBy: req.requested_by, stage: "account_request", force: plan.refresh, refreshRequestId: requestId })).jobId;
    } else {
      jobId = (await db.insertInto("enrichment_jobs").values({ stage: "account_request", account_ids: [accountId], groups: [], plan: JSON.stringify({ perAccount: [], byAdapter: {}, excluded: [] }), est_usd: 0, max_usd: 0, created_by: req.requested_by, refresh_request_id: requestId }).returning("id").executeTakeFirstOrThrow()).id;
    }
    await approveJob(db, jobId, { capUsd: PER_REQUEST_CAP_USD, by: req.requested_by, approvalText: `${STANDING_APPROVAL} Request #${requestId} by ${req.requested_by}: "${text.slice(0, 500)}"` });
    await db.updateTable("refresh_requests").set({ job_id: jobId }).where("id", "=", requestId).execute();

    if (plan.groups.length) {
      await guard("Field enrichment", async () => {
        const report = await runJob(db, graphed.tools, jobId, { concurrency: 2, waitSeconds: 240 });
        const labels = plan.groups.map((g) => GROUPS[g].label).join(", ");
        if (report.stopReason) return { step: "Field enrichment", status: "blocked", found: [], costUsd: report.usd.actualSettled + report.usd.pendingBillingWorstCase, note: report.stopReason };
        const fresh = report.items.freshCalls;
        return { step: "Field enrichment", status: report.accounts.enriched > 0 || report.accounts.cachedOrCovered > 0 ? "done" : "nothing_found", found: [], costUsd: report.usd.actualSettled + report.usd.pendingBillingWorstCase, note: fresh ? `${labels}: ${fresh} provider call${fresh > 1 ? "s" : ""}` : `${labels}: already known and fresh — nothing bought` };
      });
    }
    if (plan.contacts) await guard("Key contacts", () => contactsStep(db, graphed, jobId, accountId, domain, plan.contacts!));
    for (const q of plan.research) await guard("Web research", () => researchStep(db, graphed, jobId, accountId, q));

    const after = (await db.selectFrom("accounts").selectAll().where("id", "=", accountId).executeTakeFirstOrThrow()) as unknown as Record<string, unknown>;
    const b = snapshot(before);
    const a = snapshot(after);
    const changed = Object.keys(a).filter((k) => a[k] !== b[k]).map((k) => ({ field: k, label: FIELD_BY_KEY.get(k)?.label ?? "Competitor technology", value: JSON.parse(a[k]) as unknown }));

    const spent = await db.selectFrom("provider_runs").select(sql<string>`coalesce(sum(case when billing_settled then coalesce(billed_usd, 0) else max_usd end), 0)`.as("c")).where("first_job_id", "=", jobId).executeTakeFirstOrThrow();
    const cost = Number(spent.c) + llmUsd;
    for (const s of steps) if (s.status === "blocked") s.note = plainReason(s.note);
    const bad = steps.filter((s) => s.status === "blocked" || s.status === "failed");
    await db
      .updateTable("refresh_requests")
      .set({
        status: bad.length === 0 ? "done" : bad.length === steps.length ? "failed" : "partial",
        result: JSON.stringify({ reply: plan.reply, steps, changed, llmUsd }),
        cost_usd: String(Math.round(cost * 10000) / 10000),
        finished_at: new Date(),
      })
      .where("id", "=", requestId)
      .execute();
    if (plannerHold) await releaseModelSpend(db, plannerHold);
  } catch (e) {
    await db.updateTable("refresh_requests").set({ status: "failed", error: (e as Error).message.slice(0, 1000), finished_at: new Date() }).where("id", "=", requestId).execute();
  }
}
