import { sql, type Kysely } from "kysely";
import type { Graphed } from "@graphed-inc/sdk";
import type { Database } from "../db/types";
import { companyDomains, hubspotTime, HUBSPOT_SCHEMA } from "./crm-lifecycle";
import { normalizeDomain } from "./normalize";
import { normalizeLinkedin, setState, DAY } from "./money-titles";
import { loadHubspotFields, hf, signupField, signupFormId } from "./hubspot";
import { isOwnDomain } from "./company";

// Free sign-up form submissions from HubSpot (clients/hubspot.json signup_form_id) + what the product wrote onto the
// contact (signup_fields: a score, a yes/no flag, the integration they connected), so reps see "signed up, the product
// found something, never booked".
//
// Rewritten from scratch each run: matched accounts get signup_* / app_* set, accounts that no longer match are
// nulled. Sign-ups from the last 365 days also become contacts (source 'hubspot_signup'); those whose company
// isn't in the TAM are queued for the ICP gate (prospect_candidates source 'signup', prospect-sources.ts).

type DB = Kysely<Database>;

/** The signup form (clients/hubspot.json signup_form_id; "" = no signup sync). */
export const SIGNUP_FORM_ID = (): string => signupFormId();
export const SIGNUP_CONTACT_DAYS = 365;

// Consumer / free mailboxes: a sign-up from one of these says nothing about the company.
const FREEMAIL = new Set([
  "gmail.com", "googlemail.com", "yahoo.com", "yahoo.ca", "yahoo.co.uk", "ymail.com", "outlook.com", "hotmail.com", "hotmail.co.uk", "live.com", "msn.com",
  "icloud.com", "me.com", "mac.com", "aol.com", "proton.me", "protonmail.com", "pm.me", "gmx.com", "gmx.net", "mail.com", "zoho.com", "zohomail.com",
  "yandex.com", "yandex.ru", "qq.com", "163.com", "126.com", "naver.com", "rediffmail.com", "fastmail.com", "hey.com", "tutanota.com", "duck.com",
  "comcast.net", "verizon.net", "att.net", "sbcglobal.net", "bellsouth.net", "cox.net", "charter.net", "earthlink.net", "optonline.net", "rogers.com",
  "shaw.ca", "sympatico.ca", "bell.net", "web.de", "gmx.de", "t-online.de", "orange.fr", "free.fr", "libero.it", "mailinator.com",
]);

export function isFreemail(domain: string): boolean {
  return FREEMAIL.has(domain.toLowerCase());
}

/** 'SHOPIFY' → 'Shopify'; 'True'/'false' (a flag, not a name) → null. */
export function integrationLabel(raw: string | null | undefined): string | null {
  const v = (raw ?? "").trim();
  if (!v || /^(true|false|yes|no|none|null|0|1)$/i.test(v)) return null;
  const words = v.split(/[\s_\-]+/).filter(Boolean).map((w) => (w.length <= 3 && w === w.toUpperCase() ? w : w[0].toUpperCase() + w.slice(1).toLowerCase()));
  return words.join(" ") || null;
}

/**
 * The domains a sign-up resolves to: the associated company's domains first; otherwise the email's domain when
 * it isn't a free mailbox. Our own domains (clients/company.json) never count.
 */
export function signupDomains(company: string[], email: string | null | undefined): string[] {
  const ok = (d: string) => !isOwnDomain(d) && !isFreemail(d);
  const fromCompany = company.filter(ok);
  if (fromCompany.length) return fromCompany;
  const at = (email ?? "").lastIndexOf("@");
  if (at < 0) return [];
  const n = normalizeDomain(email!.slice(at + 1));
  return n.ok && ok(n.domain) ? [n.domain] : [];
}

export interface SignupPerson {
  cid: string;
  email: string | null;
  name: string | null;
  title: string | null;
  linkedin: string | null;
  at: number; // latest submission, epoch ms
  score: number | null; //   signup_fields.score
  flag: boolean | null; //   signup_fields.flag
  integration: string | null;
  domains: string[];
}

export interface AccountSignup {
  signupAt: number;
  name: string | null;
  email: string | null;
  title: string | null;
  score: number | null; // highest score among the account's sign-ups
  flag: boolean | null; //  true when any sign-up has the flag
  integration: string | null;
}

/** Per-account roll-up of the sign-up people matched to it. */
export function aggregateAccount(people: SignupPerson[]): AccountSignup | null {
  if (!people.length) return null;
  const byRecent = [...people].sort((a, b) => b.at - a.at);
  const latest = byRecent[0];
  const scores = people.map((p) => p.score).filter((n): n is number => n !== null);
  const flags = people.map((p) => p.flag).filter((v): v is boolean => v !== null);
  return {
    signupAt: latest.at,
    name: latest.name,
    email: latest.email,
    title: latest.title,
    score: scores.length ? Math.max(...scores) : null,
    flag: flags.length ? flags.some(Boolean) : null,
    integration: byRecent.find((p) => p.integration)?.integration ?? null,
  };
}

function num(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.max(0, Math.min(32767, Math.round(n))) : null;
}
function bool(raw: string | null | undefined): boolean | null {
  const v = (raw ?? "").trim().toLowerCase();
  if (v === "true" || v === "1") return true;
  if (v === "false" || v === "0") return false;
  return null;
}

type Row = {
  cid: string; email: string | null; first: string | null; last: string | null; title: string | null; li: string | null; at: string | null;
  score: string | null; flag: string | null; integ: string | null; dom: string | null; web: string | null; extra: string | null;
};

/** One warehouse row per (contact, company); folds them into one person with all company domains. */
export function foldRows(rows: Row[]): SignupPerson[] {
  const byId = new Map<string, SignupPerson & { company: Set<string> }>();
  for (const r of rows) {
    let p = byId.get(r.cid);
    if (!p) {
      p = {
        cid: r.cid, email: r.email?.trim().toLowerCase() || null, name: [r.first, r.last].filter(Boolean).join(" ").trim() || null,
        title: r.title?.trim() || null, linkedin: normalizeLinkedin(r.li), at: hubspotTime(r.at) ?? 0, score: num(r.score), flag: bool(r.flag),
        integration: integrationLabel(r.integ), domains: [], company: new Set(),
      };
      byId.set(r.cid, p);
    }
    for (const d of companyDomains(r)) p.company.add(d);
  }
  return [...byId.values()].map(({ company, ...p }) => ({ ...p, domains: signupDomains([...company], p.email) })).filter((p) => p.at > 0);
}

/** The contact column for a product field (clients/hubspot.json signup_fields), or NULL when it isn't set. */
function productField(kind: "score" | "flag" | "integration"): string {
  const { column } = signupField(kind);
  return column ? hf("contact", column, "ct.") : "NULL";
}

export const SIGNUP_SQL = (): string => `select toString(ct.id) as cid, lower(ct.property_email) as email, ct.property_firstname as first, ct.property_lastname as last,
    ct.property_jobtitle as title, ct.property_hs_linkedin_url as li, toString(s.at) as at, toString(${productField("score")}) as score,
    toString(${productField("flag")}) as flag, ${productField("integration")} as integ,
    c.property_domain as dom, c.property_website as web, ${hf("company", "property_hs_additional_domains", "c.")} as extra
  from ${HUBSPOT_SCHEMA}.contact ct
  join (select contact_id, max(timestamp) as at from ${HUBSPOT_SCHEMA}.contact_form_submission where form_id = '${SIGNUP_FORM_ID()}' group by contact_id) s on s.contact_id = ct.id
  left join (select distinct contact_id, company_id from ${HUBSPOT_SCHEMA}.contact_company) cc on cc.contact_id = ct.id
  left join ${HUBSPOT_SCHEMA}.company c on c.id = cc.company_id and coalesce(c._fivetran_deleted, false) = false
  where coalesce(ct._fivetran_deleted, false) = false`;

export interface SignupsReport {
  signupContacts: number; withCompanyDomain: number; matchedAccounts: number; withScore: number; withFlag: number;
  contactsUpserted: number; queuedForGate: number; cleared: number; ms: number;
}

const BATCH = 500;
const chunks = <T,>(a: T[], n = BATCH): T[][] => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, (i + 1) * n));

export async function syncSignups(db: DB, graphed: Graphed, opts: { dryRun?: boolean; log?: (m: string) => void } = {}): Promise<SignupsReport> {
  const t0 = Date.now();
  const log = opts.log ?? (() => {});
  const out: SignupsReport = { signupContacts: 0, withCompanyDomain: 0, matchedAccounts: 0, withScore: 0, withFlag: 0, contactsUpserted: 0, queuedForGate: 0, cleared: 0, ms: 0 };
  if (!graphed.isConfigured()) return out;

  if (!SIGNUP_FORM_ID()) return out;
  await loadHubspotFields(graphed);
  const { results } = await graphed.warehouse.query<Row>(SIGNUP_SQL());
  const people = foldRows(results);
  out.signupContacts = people.length;
  // A near-empty read is an outage, not 6,900 deleted sign-ups; don't wipe the columns on it.
  if (people.length < 100) { log(`signups: only ${people.length} contacts from the warehouse, leaving the TAM as is`); out.ms = Date.now() - t0; return out; }
  const withDomain = people.filter((p) => p.domains.length);
  out.withCompanyDomain = withDomain.length;

  // Domain → account id (alias rows point at the parent).
  const accRows = await db.selectFrom("accounts").select(["id", "domain", "aliases", "alias_of", "tam_status"]).where("tam_status", "in", ["active", "alias"]).execute();
  const byDomain = new Map<string, string>();
  for (const a of accRows) if (a.tam_status === "active") { byDomain.set(a.domain, String(a.id)); for (const al of a.aliases ?? []) if (!byDomain.has(al)) byDomain.set(al, String(a.id)); }
  for (const a of accRows) if (a.tam_status === "alias" && a.alias_of) byDomain.set(a.domain, String(a.alias_of));

  const perAccount = new Map<string, SignupPerson[]>();
  const unmatched: SignupPerson[] = [];
  const personAccount = new Map<string, string>();
  for (const p of withDomain) {
    const id = p.domains.map((d) => byDomain.get(d)).find((x) => x);
    if (!id) { unmatched.push(p); continue; }
    personAccount.set(p.cid, id);
    (perAccount.get(id) ?? perAccount.set(id, []).get(id)!).push(p);
  }
  const agg = new Map<string, AccountSignup>();
  for (const [id, ps] of perAccount) agg.set(id, aggregateAccount(ps)!);
  out.matchedAccounts = agg.size;
  out.withScore = [...agg.values()].filter((a) => (a.score ?? 0) > 0).length;
  out.withFlag = [...agg.values()].filter((a) => a.flag).length;

  const cutoff = Date.now() - SIGNUP_CONTACT_DAYS * DAY;
  const recentMatched = people.filter((p) => personAccount.has(p.cid) && p.at >= cutoff && (p.email || p.linkedin));
  const toQueue = new Map<string, SignupPerson>(); // domain → latest person
  for (const p of unmatched) if (p.at >= cutoff && (!toQueue.has(p.domains[0]) || toQueue.get(p.domains[0])!.at < p.at)) toQueue.set(p.domains[0], p);

  if (opts.dryRun) {
    out.contactsUpserted = recentMatched.length;
    out.queuedForGate = toQueue.size;
    for (const [id, a] of [...agg.entries()].slice(0, 10)) log(`signups sample: account ${id} <- ${a.email} (${a.title ?? "no title"}) at ${new Date(a.signupAt).toISOString().slice(0, 10)}, score ${a.score ?? "?"}, flag ${a.flag ?? "?"}, ${a.integration ?? "no integration"}`);
  } else {
    const ids = [...agg.keys()];
    for (const batch of chunks(ids)) {
      const v = batch.map((id) => agg.get(id)!);
      await sql`update accounts a set signup_at = v.at, signup_name = v.name, signup_email = v.email, signup_title = v.title,
          app_score = v.score, app_flag = v.flag, app_integration = v.integ
        from unnest(${batch}::bigint[], ${v.map((x) => new Date(x.signupAt).toISOString())}::timestamptz[], ${v.map((x) => x.name)}::text[], ${v.map((x) => x.email)}::text[],
          ${v.map((x) => x.title)}::text[], ${v.map((x) => x.score)}::smallint[], ${v.map((x) => x.flag)}::boolean[], ${v.map((x) => x.integration)}::text[]) as v(id, at, name, email, title, score, flag, integ)
        where a.id = v.id`.execute(db);
    }
    const cleared = await sql`update accounts set signup_at = null, signup_name = null, signup_email = null, signup_title = null,
        app_score = null, app_flag = null, app_integration = null
      where (signup_at is not null or app_score is not null or app_flag is not null or app_integration is not null) and id <> all(${ids}::bigint[])`.execute(db);
    out.cleared = Number(cleared.numAffectedRows ?? 0);

    // Contacts. With a LinkedIn URL: the (account_id, linkedin_url) unique index. Without: (account_id, lower(work_email)).
    const seen = new Set<string>();
    const withLi: { a: string; p: SignupPerson }[] = [];
    const noLi: { a: string; p: SignupPerson }[] = [];
    for (const p of [...recentMatched].sort((x, y) => y.at - x.at)) {
      const a = personAccount.get(p.cid)!;
      const key = p.linkedin ? `li|${a}|${p.linkedin}` : `em|${a}|${p.email}`;
      if (seen.has(key)) continue;
      seen.add(key);
      (p.linkedin ? withLi : noLi).push({ a, p });
    }
    for (const batch of chunks(withLi)) {
      await sql`insert into contacts (account_id, full_name, title, role_bucket, work_email, linkedin_url, source)
        select * from unnest(${batch.map((x) => x.a)}::bigint[], ${batch.map((x) => x.p.name)}::text[], ${batch.map((x) => x.p.title)}::text[],
          ${batch.map(() => "signup")}::text[], ${batch.map((x) => x.p.email)}::text[], ${batch.map((x) => x.p.linkedin)}::text[], ${batch.map(() => "hubspot_signup")}::text[])
        on conflict (account_id, linkedin_url) where linkedin_url is not null do update set full_name = coalesce(excluded.full_name, contacts.full_name),
          title = coalesce(excluded.title, contacts.title), work_email = coalesce(contacts.work_email, excluded.work_email), updated_at = now()`.execute(db);
    }
    for (const batch of chunks(noLi)) {
      const args = [batch.map((x) => x.a), batch.map((x) => x.p.name), batch.map((x) => x.p.title), batch.map((x) => x.p.email)] as const;
      await sql`update contacts c set full_name = coalesce(v.name, c.full_name), title = coalesce(v.title, c.title), updated_at = now()
        from unnest(${args[0]}::bigint[], ${args[1]}::text[], ${args[2]}::text[], ${args[3]}::text[]) as v(account_id, name, title, email)
        where c.account_id = v.account_id and lower(c.work_email) = v.email`.execute(db);
      await sql`insert into contacts (account_id, full_name, title, role_bucket, work_email, source)
        select v.account_id, v.name, v.title, 'signup', v.email, 'hubspot_signup'
        from unnest(${args[0]}::bigint[], ${args[1]}::text[], ${args[2]}::text[], ${args[3]}::text[]) as v(account_id, name, title, email)
        where not exists (select 1 from contacts c where c.account_id = v.account_id and lower(c.work_email) = v.email)`.execute(db);
    }
    out.contactsUpserted = withLi.length + noLi.length;

    // Not in the TAM: the ICP gate decides (prospect-sources.ts, source "signup").
    for (const batch of chunks([...toQueue.entries()], 200)) {
      const r = await sql`insert into prospect_candidates (domain, source, source_ref)
        select d, 'signup', r::jsonb from unnest(${batch.map(([d]) => d)}::text[], ${batch.map(([, p]) => JSON.stringify({ name: p.name, title: p.title, signed_up: new Date(p.at).toISOString().slice(0, 10) }))}::text[]) as t(d, r)
        on conflict (domain) do nothing`.execute(db);
      out.queuedForGate += Number(r.numAffectedRows ?? 0);
    }
  }
  out.ms = Date.now() - t0;
  if (!opts.dryRun) await setState(db, "signups_last_run", { at: new Date().toISOString(), ...out });
  log(`signups${opts.dryRun ? " (dry run)" : ""}: ${out.signupContacts} contacts, ${out.withCompanyDomain} with a domain, ${out.matchedAccounts} TAM accounts (${out.withScore} with a score, ${out.withFlag} flagged), ${out.contactsUpserted} contacts, ${out.queuedForGate} queued for the gate, ${out.cleared} cleared, ${out.ms}ms`);
  return out;
}
