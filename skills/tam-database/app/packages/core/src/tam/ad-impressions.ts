import { sql, type Kysely } from "kysely";
import type { Database } from "../db/types";
import { downloadText, storageConfigured, storageExists } from "../storage";
import { normalizeDomain } from "./normalize";

// LinkedIn ad reach per account (optional, from a Factors report), for the ad-audience plays: who has never seen our ads,
// and who has seen plenty but never visited.
//
// Source: Factors saved report "LinkedIn ads impressions by account" (company-level LinkedIn impressions by
// domain). Meta and Google don't report impressions by company, so LinkedIn is the only network we can see.
//   daily     the factors-tam-feed cloud routine drops yesterday's pull at factors/linkedin/<YYYY-MM-DD>.json
//             (the raw connector output, unchanged)
//   backfill  factors/linkedin/backfill.json = {network, chunks: [{from, to, rows: [[name, domain, impressions]]}]}
//             built from contiguous 3-day pulls (7-day pulls crash the connector)
// Only the report's dateless group is read: it is complete, while the per-day group can be capped.

type DB = Kysely<Database>;

export const LINKEDIN_PREFIX = "factors/linkedin/";
export const LINKEDIN_BACKFILL_KEY = `${LINKEDIN_PREFIX}backfill.json`;

export interface ImpressionWindow { from: string; to: string; rows: { name: string | null; domain: string; impressions: number }[] }

type Group = { headers: string[]; rows?: unknown[][] | null };

/** Raw connector output → the dateless group's rows, summed per normalized domain. */
export function parseImpressionReport(raw: string): ImpressionWindow["rows"] {
  let body = JSON.parse(raw) as Record<string, unknown>;
  if (typeof body.result === "string") {
    const s = body.result;
    body = JSON.parse(s.slice(s.indexOf("{"))) as Record<string, unknown>;
  }
  const res = body.results as Group[] | { result_group?: Group[] } | undefined;
  const groups = Array.isArray(res) ? res : res?.result_group ?? [];
  const g = groups.find((x) => !x.headers.includes("datetime") && x.headers.includes("company_domain"));
  if (!g) throw new Error("not the LinkedIn impressions report: no dateless group with company_domain");
  const iName = g.headers.indexOf("company_localized_name");
  const iDom = g.headers.indexOf("company_domain");
  const iImp = g.headers.findIndex((h) => h.includes("impressions"));
  if (iImp < 0) throw new Error(`no impressions column: ${g.headers.join(", ")}`);
  return collapse((g.rows ?? []).map((r) => [r[iName], r[iDom], r[iImp]]));
}

function collapse(rows: unknown[][]): ImpressionWindow["rows"] {
  const by = new Map<string, { name: string | null; domain: string; impressions: number }>();
  for (const [name, rawDomain, imp] of rows) {
    const d = normalizeDomain(String(rawDomain ?? ""));
    if (!d.ok) continue;
    const cur = by.get(d.domain) ?? { name: name ? String(name) : null, domain: d.domain, impressions: 0 };
    cur.impressions += Math.max(0, Math.round(Number(imp) || 0));
    by.set(d.domain, cur);
  }
  return [...by.values()];
}

export function parseBackfill(raw: string): ImpressionWindow[] {
  const body = JSON.parse(raw) as { chunks?: { from: string; to: string; rows: unknown[][] }[] };
  if (!Array.isArray(body.chunks)) throw new Error("backfill file has no chunks");
  return body.chunks.map((c) => ({ from: c.from, to: c.to, rows: collapse(c.rows) }));
}

/** Replaces the network's rows for this window (same day_from) and records the file. */
export async function ingestWindow(db: DB, network: string, w: ImpressionWindow, storageKey: string | null): Promise<{ rows: number; seen: number; impressions: number }> {
  const seen = w.rows.filter((r) => r.impressions > 0);
  await db.transaction().execute(async (trx) => {
    await trx.deleteFrom("ad_impressions").where("network", "=", network).where("day_from", "=", w.from).execute();
    for (let i = 0; i < w.rows.length; i += 2000) {
      await trx
        .insertInto("ad_impressions")
        .values(w.rows.slice(i, i + 2000).map((r) => ({ network, domain: r.domain, day_from: w.from, day_to: w.to, company_name: r.name, impressions: r.impressions, storage_key: storageKey })))
        .onConflict((oc) => oc.columns(["network", "domain", "day_from"]).doUpdateSet((eb) => ({ impressions: eb.ref("excluded.impressions"), day_to: eb.ref("excluded.day_to") })))
        .execute();
    }
  });
  return { rows: w.rows.length, seen: seen.length, impressions: seen.reduce((s, r) => s + r.impressions, 0) };
}

/** Links impression rows to TAM accounts by domain or alias (new accounts arrive daily, so this re-runs). */
export async function linkImpressions(db: DB): Promise<number> {
  // Two equi-joins, not `a.domain = i.domain or i.domain = any(a.aliases)`: the OR forces a nested loop
  // (240K rows × 183K accounts ran 9+ minutes).
  const byDomain = await sql`
    update ad_impressions i set account_id = coalesce(a.alias_of, a.id) from accounts a
    where a.domain = i.domain and i.account_id is distinct from coalesce(a.alias_of, a.id)`.execute(db);
  const byAlias = await sql`
    update ad_impressions i set account_id = x.id
    from (select a.id, unnest(a.aliases) as alias from accounts a where cardinality(a.aliases) > 0) x
    where x.alias = i.domain and i.account_id is null
      and not exists (select 1 from accounts d where d.domain = i.domain)`.execute(db);
  return Number(byDomain.numAffectedRows ?? 0) + Number(byAlias.numAffectedRows ?? 0);
}

async function record(db: DB, key: string, network: string, from: string, to: string, r: { rows: number; seen: number; impressions: number }) {
  const v = { storage_key: key, network, day_from: from, day_to: to, rows: r.rows, domains_seen: r.seen, impressions: r.impressions };
  await db.insertInto("ad_impression_files").values(v).onConflict((oc) => oc.column("storage_key").doUpdateSet({ ...v, ingested_at: new Date() })).execute();
}

/** Daily files for the last `days` ET days plus the one-off backfill file, each ingested once. */
export async function ingestPendingImpressions(db: DB, opts: { days?: number; reingest?: boolean; log?: (m: string) => void } = {}) {
  if (!storageConfigured()) return [];
  const done = new Set((await db.selectFrom("ad_impression_files").select("storage_key").execute()).map((r) => r.storage_key));
  const out: { key: string; rows: number; seen: number; impressions: number }[] = [];
  if (opts.reingest || !done.has(LINKEDIN_BACKFILL_KEY)) {
    if (await storageExists(LINKEDIN_BACKFILL_KEY)) {
      const chunks = parseBackfill(await downloadText(LINKEDIN_BACKFILL_KEY));
      const tot = { rows: 0, seen: 0, impressions: 0 };
      for (const c of chunks) {
        const r = await ingestWindow(db, "linkedin", c, LINKEDIN_BACKFILL_KEY);
        tot.rows += r.rows; tot.seen += r.seen; tot.impressions += r.impressions;
      }
      if (chunks.length) await record(db, LINKEDIN_BACKFILL_KEY, "linkedin", chunks[0].from, chunks[chunks.length - 1].to, tot);
      opts.log?.(`linkedin backfill: ${chunks.length} windows, ${tot.impressions} impressions`);
      out.push({ key: LINKEDIN_BACKFILL_KEY, ...tot });
    }
  }
  for (let back = opts.days ?? 14; back >= 1; back--) {
    const day = new Date(Date.now() - back * 86400000).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
    const key = `${LINKEDIN_PREFIX}${day}.json`;
    if (done.has(key) && !opts.reingest) continue;
    if (!(await storageExists(key))) continue;
    // A backfill window already covering this day wins: ingesting both would double-count it.
    const covered = await db.selectFrom("ad_impressions").select("domain").where("network", "=", "linkedin").where("storage_key", "=", LINKEDIN_BACKFILL_KEY)
      .where("day_from", "<=", day).where("day_to", ">=", day).limit(1).executeTakeFirst();
    if (covered) { opts.log?.(`linkedin ${day}: inside the backfill, skipped`); continue; }
    const r = await ingestWindow(db, "linkedin", { from: day, to: day, rows: parseImpressionReport(await downloadText(key)) }, key);
    await record(db, key, "linkedin", day, day, r);
    // Factors returns at most 10,000 companies per pull, highest impressions first (month-end days hit it).
    opts.log?.(`linkedin ${day}: ${r.seen} companies, ${r.impressions} impressions${r.rows >= 10000 ? " (hit Factors' 10K-row cap: the smallest accounts are missing)" : ""}`);
    out.push({ key, ...r });
  }
  await linkImpressions(db);
  return out;
}
