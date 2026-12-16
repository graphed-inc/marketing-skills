import { sql, type Kysely } from "kysely";
import type { Graphed } from "@graphed-inc/sdk";
import type { Database } from "../db/types";
import { refreshCurrent } from "./current";
import { HUBSPOT_SCHEMA } from "./crm-lifecycle";

type DB = Kysely<Database>;

// Account names AEs can read (2026-11-16, before the rollout). The TAM sheet's names are often the store's page title or
// a run-together domain: "Start a Business, Protect Your Family", "Grills, Outdoor Kitchens, & Outdoor Living",
// "Leatherworks" (leatherworks.example), "Pipewell (acq. by BigCo)". When the account is linked to a HubSpot
// company whose name looks right, that name wins. Free (warehouse), daily in crm-daily. A manual correction (precedence 100)
// still beats it; nothing is written when the sheet name already looks fine.
const SOURCE = "hubspot_company_name";
const PRECEDENCE = 65; // above the curated sheet (60), below manual (100)

const stem = (domain: string) => domain.toLowerCase().replace(/^www\./, "").split(".")[0].replace(/[^a-z0-9]/g, "");

/** True when a name reads like a page title, a tagline or a domain with the spaces lost, rather than a company name. */
export function looksBadName(name: string | null | undefined, domain: string): boolean {
  const n = (name ?? "").trim();
  if (!n) return true;
  if (/[,|]|\s[-–—:]\s|\bacq(\.|uired\b)|^home$|^shop$|^welcome\b|official (site|store|website)/i.test(n)) return true;
  if (n.split(/\s+/).length > 5) return true;
  // "Leatherworks", "Highendhome": one lower-case-after-the-first word that is just the domain, 9+ letters. This also
  // flags real one-word brands ("Mentimeter"), which is harmless: a name is only replaced when HubSpot's differs.
  const flat = n.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!/\s/.test(n) && n.length >= 9 && flat === stem(domain) && n.slice(1) === n.slice(1).toLowerCase()) return true;
  return false;
}

/** A HubSpot name worth using: short, not a tagline, not an email or URL. */
export function goodHubspotName(name: string | null | undefined): boolean {
  const n = (name ?? "").trim();
  return n.length >= 2 && n.length <= 60 && !/[@/]|https?:|\.(com|net|io|co)\b/i.test(n) && !/[,|]|\s[-–—:]\s/.test(n) && n.split(/\s+/).length <= 5;
}

export async function syncHubspotNames(db: DB, graphed: Graphed, opts: { log?: (m: string) => void } = {}) {
  const log = opts.log ?? (() => {});
  const PAGE = 20000;
  const hs = new Map<string, string>();
  for (let offset = 0; ; offset += PAGE) {
    const { results } = await graphed.warehouse.query<{ id: string; name: string | null }>(
      `select toString(id) as id, property_name as name from ${HUBSPOT_SCHEMA}.company
       where coalesce(_fivetran_deleted, false) = false and property_name is not null order by id limit ${PAGE} offset ${offset}`,
    );
    for (const r of results) if (r.name) hs.set(r.id, r.name.trim());
    if (results.length < PAGE) break;
  }
  if (hs.size < 1000) throw new Error(`only ${hs.size} HubSpot company names came back — refusing to touch names`);

  const accounts = await db.selectFrom("accounts").select(["id", "domain", "name", "crm_company_id"]).where("crm_company_id", "is not", null).execute();
  const existing = await db.selectFrom("observations").select(["id", "account_id", sql<string>`value #>> '{}'`.as("v")]).where("source_name", "=", SOURCE).where("status", "=", "active").execute();
  const current = new Map(existing.map((o) => [String(o.account_id), o]));
  const add: { account_id: string; name: string }[] = [];
  const retire: string[] = [];
  for (const a of accounts) {
    const mine = current.get(String(a.id));
    const sheetName = mine && a.name === mine.v ? null : a.name; // the name column already shows ours; judge the one underneath
    const want = hs.get(String(a.crm_company_id));
    const use = want && goodHubspotName(want) && (mine ? true : looksBadName(sheetName, a.domain)) && want !== sheetName ? want : null;
    if (mine && mine.v !== use) retire.push(mine.id);
    if (use && (!mine || mine.v !== use)) add.push({ account_id: String(a.id), name: use });
  }
  if (retire.length) for (let i = 0; i < retire.length; i += 5000) await db.updateTable("observations").set({ status: "rejected" }).where("id", "in", retire.slice(i, i + 5000)).execute();
  for (let i = 0; i < add.length; i += 2000) {
    await db.insertInto("observations").values(add.slice(i, i + 2000).map((x) => ({
      account_id: x.account_id, field_key: "name", value: JSON.stringify(x.name), source_kind: "curated_import", source_name: SOURCE,
      precedence: PRECEDENCE, observed_at: new Date(), date_basis: "observed", confidence: "confirmed",
      method: "HubSpot company name, used because the TAM sheet's name read like a page title or a run-together domain",
    }))).execute();
  }
  const touched = [...new Set([...add.map((x) => x.account_id), ...existing.filter((o) => retire.includes(o.id)).map((o) => String(o.account_id))])];
  for (let i = 0; i < touched.length; i += 5000) await refreshCurrent(db, touched.slice(i, i + 5000));
  const report = { hubspotNames: hs.size, linkedAccounts: accounts.length, renamed: add.length, retired: retire.length };
  log(`names: ${JSON.stringify(report)}`);
  return report;
}
