import type { Kysely, Transaction } from "kysely";
import type { Database, Provenance } from "../db/types";
import { COLUMN_FIELDS, COMPETITORS } from "./fields";
import { exportRows, type Filters } from "./query";
import { proofFor } from "./proof";
import { redactAccount } from "./apikeys";
import { knownTool, lostToLabel, realLostTo, whyNow, whyNowLine, type WhyNowRow } from "./why-now";

// CSV export of a filter set or saved segment. Bounded (EXPORT_MAX_ROWS), records a
// snapshot of the exact account ids exported, and never triggers enrichment.
//
// Formats (2026-11-05, so a play goes straight into a channel):
//   full      every column + provenance (analysis, agents)
//   linkedin  LinkedIn Campaign Manager company-list template; headers must match exactly, min 300 rows
//   sequence  one row per known contact (Smartlead / Instantly / Apollo); accounts without a contact
//             still get a row with blank person fields, so the file doubles as an enrichment list
//   hubspot   HubSpot company import (Record ID updates the existing company instead of duplicating it)
//   primer    Primer account upload (optional ad-audience tool): merchant_name, domain_url, linkedin_url — bare domains,
//             canonical LinkedIn company URLs, staging/QA hosts and hosted-store subdomains dropped (primerLines)

export const EXPORT_MAX_ROWS = 25000;
export const EXPORT_FORMATS = ["full", "linkedin", "sequence", "hubspot", "primer"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

/**
 * One CSV cell. Text that a spreadsheet would run as a formula (starts with = + - @, a tab or a carriage return)
 * gets a leading ' so it opens as text; plain numbers ("-0.25") are left alone.
 */
export function cell(v: unknown): string {
  if (v === null || v === undefined) return "";
  let s = v instanceof Date ? v.toISOString().slice(0, 10) : typeof v === "object" ? JSON.stringify(v) : String(v);
  if (/^[=+\-@\t\r]/.test(s) && !/^[-+]?\d+(\.\d+)?(e[-+]?\d+)?$/i.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const EVIDENCE_FIELDS = ["revenue_annual_usd", "store_created_date", "sig_new_leader", "sig_website_visit", "ecom_subsegment"];

export async function buildExport(
  readDb: Kysely<Database>,
  f: Filters,
  record: { writer: (fn: (trx: Transaction<Database>) => Promise<string>) => Promise<string>; requestedBy: string; segmentId?: string | null; segmentVersion?: number | null },
  format: ExportFormat = "full",
  opts: { includeContacts?: boolean } = {},
): Promise<{ csv: string; rowCount: number; truncated: boolean; exportId: string }> {
  // includeContacts false (a read-API key without the contacts scope): no person columns, no per-contact format.
  const includeContacts = opts.includeContacts ?? true;
  if (!includeContacts && format === "sequence") throw new Error("the sequence export lists people: it needs a key with the contacts scope");
  const found = await exportRows(readDb, f, EXPORT_MAX_ROWS);
  const truncated = found.truncated;
  const rows = includeContacts ? found.rows : (found.rows as Record<string, unknown>[]).map((r) => redactAccount(r));
  const lines = format === "full" ? fullLines(rows as Record<string, unknown>[]) : format === "linkedin" ? linkedinLines(rows as Record<string, unknown>[])
    : format === "hubspot" ? hubspotLines(rows as Record<string, unknown>[]) : format === "primer" ? primerLines(rows as Record<string, unknown>[])
    : await sequenceLines(readDb, rows as Record<string, unknown>[]);
  const ids = (rows as { id: string }[]).map((r) => r.id);
  const exportId = await record.writer(async (trx) => {
    const row = await trx
      .insertInto("exports")
      .values({ segment_id: record.segmentId ?? null, segment_version: record.segmentVersion ?? null, filters: JSON.stringify({ ...f, format }), account_ids: ids, row_count: ids.length, truncated, requested_by: record.requestedBy })
      .returning("id")
      .executeTakeFirstOrThrow();
    return row.id;
  });
  return { csv: lines.join("\n") + "\n", rowCount: ids.length, truncated, exportId };
}

function fullLines(rows: Record<string, unknown>[]): string[] {
  const cols = COLUMN_FIELDS.map((c) => c.column);
  const header = [
    "account_id", "domain", ...cols, "hubspot_lifecycle", "hubspot_owner", "hubspot_owner_is_ae", "hubspot_last_contacted",
    ...COMPETITORS.map((c) => `uses_${c}`),
    ...EVIDENCE_FIELDS.flatMap((k) => [`${k}__source`, `${k}__as_of`, `${k}__date_basis`]),
    "crm_lost_to", "crm_lost_at", "next_renewal", "renewal_basis", "call_tool", "call_evaluating", "call_pains", "call_trigger", "call_quote", "call_last_at",
    "call_pain_tags", "integration_gaps", "lost_reason", "lost_reason_detail", "lost_reason_rep", "lost_reason_differs", "lost_reason_to", "lost_reason_at", "lost_revisit", "lost_revisit_when",
    "money_hire_name", "money_hire_title", "money_hire_start", "champion_name", "champion_from", "store_breakout", "store_plan", "store_visits",
    "linkedin_impressions_90d", "why_now", "signal_flags_expired", "last_updated",
  ];
  const now = Date.now();
  const lines = [header.join(",")];
  for (const r of rows) {
    const prov = (r.provenance ?? {}) as Record<string, Provenance>;
    const tech = (r.competitor_tech ?? {}) as Record<string, string>;
    const expires = (r.signal_expires ?? {}) as Record<string, string>;
    const expired = Object.entries(expires).filter(([, v]) => Date.parse(v) < now).map(([k]) => k);
    lines.push([
      r.id, r.domain, ...cols.map((c) => r[c]), r.crm_lifecycle, r.owner_name, r.owner_is_ae, r.crm_last_contacted,
      ...COMPETITORS.map((c) => tech[c] ?? "unknown"),
      ...EVIDENCE_FIELDS.flatMap((k) => [prov[k]?.src, prov[k]?.event ?? prov[k]?.at?.slice(0, 10), prov[k]?.basis]),
      r.crm_lost_to, r.crm_lost_at, r.next_renewal, renewalBasis(r), r.call_tool, list(r.call_evaluating), list(r.call_pains), r.call_trigger, r.call_quote, r.call_last_at,
      list(r.call_pain_tags), list(r.integration_gaps), r.lost_reason, r.lost_reason_detail, r.lost_reason_rep, r.lost_reason_differs, r.lost_reason_to, r.lost_reason_at, r.lost_revisit, r.lost_revisit_when,
      r.money_hire_name, r.money_hire_title, r.money_hire_start, r.champion_name, r.champion_from, list(r.store_breakout), r.store_plan, r.store_visits,
      r.li_impressions_90d, whyNowLine(whyNow(r as WhyNowRow, now)), expired.join(";"), r.updated_at,
    ].map(cell).join(","));
  }
  return lines;
}

const list = (v: unknown) => (Array.isArray(v) ? v.join("; ") : v);
const renewalBasis = (r: Record<string, unknown>) => (!r.next_renewal ? "" : r.crm_competitor_renewal || r.call_renewal_basis === "stated" ? "stated" : "estimated");

const knownLostTo = (r: Record<string, unknown>) => realLostTo(r as { lost_reason_to?: string | null }) ?? (r.crm_lost_to as string | null) ?? null;

const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));

function linkedinLines(rows: Record<string, unknown>[]): string[] {
  const lines = ["companyname,companywebsite,companyemaildomain,linkedincompanypageurl,stocksymbol,industry,city,state,companycountry,zipcode"];
  // Industry is left blank: ours is a free-text path, LinkedIn expects its own taxonomy and rejects mismatches.
  for (const r of rows) lines.push([r.name ?? r.domain, r.domain, r.domain, r.linkedin_url, "", "", r.hq_city, r.hq_state, r.hq_country, ""].map(cell).join(","));
  return lines;
}

// Hosts that are someone's test or staging site, not the brand (shop-qa.brand.com, dev.brand.com).
// Only subdomain labels are checked, so a brand like test-kitchen.example stays.
const NON_PROD_LABEL = /(^|-)(qa|dev|stage|staging|stg|test|testing|sandbox|uat|preview)(-|\d*$)/;
export const nonProdHost = (domain: string) => domain.split(".").slice(0, -2).some((l) => NON_PROD_LABEL.test(l));

/** Canonical https://www.linkedin.com/company/<slug> (or /school/, /showcase/); anything else (a person, a post) is blank. */
export function linkedinCompanyUrl(raw: unknown): string {
  const m = /linkedin\.com\/(company|school|showcase)\/([^/?#\s]+)/i.exec(String(raw ?? ""));
  if (!m) return "";
  let slug = m[2];
  try { slug = decodeURIComponent(slug); } catch { /* keep as-is */ }
  return `https://www.linkedin.com/${m[1].toLowerCase()}/${encodeURIComponent(slug.trim()).replace(/%26/g, "&")}`;
}

/**
 * Brand name for Primer: no ™®©, no "OFFICIAL SITE" / "| Online Store" tails, the first part of a "Brand | tagline"
 * title; falls back to the domain (as Primer's own example does) when the name is a homepage headline, not a brand.
 */
export function merchantName(name: unknown, domain: string): string {
  let n = String(name ?? "").replace(/[™®©]/g, "").replace(/\s+/g, " ").trim();
  n = n.replace(/[\s|–—:-]*(the\s+)?(official\s+(site|store|website|shop|online\s+store)|online\s+(store|shop)|shop\s+now|home\s*page|home)\s*$/i, "").trim();
  const first = n.split(/\s+[|–—·:]\s+|\s*\|\s*/)[0].trim();
  if (first.length >= 2) n = first;
  if (!n || n.length > 50 || /[〖〗【】\[\]#!?]|\b(free shipping|shop|buy|best|join)\b/i.test(n)) return domain;
  return n;
}

function primerLines(rows: Record<string, unknown>[]): string[] {
  const lines = ["merchant_name,domain_url,linkedin_url"];
  const seen = new Set<string>();
  for (const r of rows) {
    const domain = String(r.domain ?? "").toLowerCase();
    if (!domain || r.hosted_store === true || nonProdHost(domain) || seen.has(domain)) continue;
    seen.add(domain);
    lines.push([merchantName(r.name, domain), domain, linkedinCompanyUrl(r.linkedin_url)].map(cell).join(","));
  }
  return lines;
}

function hubspotLines(rows: Record<string, unknown>[]): string[] {
  const lines = ["Record ID,Company name,Company Domain Name,City,State/Region,Country/Region,Annual Revenue,LinkedIn Company Page"];
  for (const r of rows) {
    const rev = r.revenue_annual_usd === null || r.revenue_annual_usd === undefined ? "" : Math.round(Number(r.revenue_annual_usd));
    lines.push([r.crm_company_id, r.name ?? r.domain, r.domain, r.hq_city, r.hq_state, r.hq_country, rev, r.linkedin_url].map(cell).join(","));
  }
  return lines;
}

async function sequenceLines(db: Kysely<Database>, rows: Record<string, unknown>[]): Promise<string[]> {
  const lines = ["email,email_status,first_name,last_name,title,role_started,linkedin_url,company_name,website,why_now,lost_to,competitor_renewal,renewal_basis,call_context,hubspot_owner,hubspot_company_id,account_id,proof_story,proof_url"];
  const ids = rows.map((r) => String(r.id));
  type C = { full_name: string | null; title: string | null; work_email: string | null; email_status: string | null; linkedin_url: string | null; employment_start: Date | null; role_bucket: string | null };
  const contacts = new Map<string, C[]>();
  for (let i = 0; i < ids.length; i += 5000) {
    const found = await db
      .selectFrom("contacts")
      .select(["account_id", "full_name", "title", "work_email", "email_status", "linkedin_url", "employment_start", "role_bucket"])
      .where("account_id", "in", ids.slice(i, i + 5000))
      // Verified bad addresses never go into a sequence (email-verify.ts); unchecked ones still do.
      .where((eb) => eb.or([eb("email_status", "is", null), eb("email_status", "not in", ["invalid", "disposable"])]))
      .execute();
    for (const c of found) contacts.set(String(c.account_id), [...(contacts.get(String(c.account_id)) ?? []), c]);
  }
  const now = Date.now();
  // The new hire first (newest start), then a free sign-up, then a buyer title (money-titles.ts), then founders
  // (ahead of everyone else at companies under $10M, where the founder usually decides). Same order as priority.ts.
  const BUCKET: Record<string, number> = { signup: 5, buyer: 4 };
  const bucketRank = (r: Record<string, unknown>, b: string | null) =>
    b === "founder" ? (Number(r.revenue_annual_usd ?? Infinity) < 10_000_000 ? 3 : 1) : BUCKET[b ?? ""] ?? 0;
  const recent = (c: C) => (c.employment_start && now - new Date(c.employment_start).getTime() <= 120 * 86400000 ? new Date(c.employment_start).getTime() : 0);
  for (const r of rows) {
    const context = [r.lost_reason_detail ? `Lost: ${r.lost_reason_detail}` : null, r.call_trigger, Array.isArray(r.call_pains) ? (r.call_pains as string[]).join("; ") : null].filter(Boolean).join(" · ");
    const proof = proofFor({ ...(r as object), tool: knownTool(r as { crm_lost_to?: string | null; call_tool?: string | null; lost_reason_to?: string | null }) });
    const company = [r.name ?? r.domain, r.domain, whyNowLine(whyNow(r as WhyNowRow, now)), lostToLabel(str(knownLostTo(r) ?? r.call_tool)), r.next_renewal, renewalBasis(r), context, r.owner_name, r.crm_company_id, r.id, proof?.line ?? "", proof?.url ?? ""];
    const people = (contacts.get(String(r.id)) ?? []).sort((x, y) => recent(y) - recent(x) || bucketRank(r, y.role_bucket) - bucketRank(r, x.role_bucket));
    if (!people.length) lines.push(["", "", "", "", "", "", "", ...company].map(cell).join(","));
    for (const p of people) {
      const [first, ...rest] = str(p.full_name).trim().split(/\s+/);
      lines.push([p.work_email, p.work_email ? (p.email_status ?? "unchecked") : "", first ?? "", rest.join(" "), p.title, p.employment_start, p.linkedin_url, ...company].map(cell).join(","));
    }
  }
  return lines;
}
