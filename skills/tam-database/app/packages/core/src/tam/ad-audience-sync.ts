import { sql, type Kysely } from "kysely";
import type { Database, PrimerStatusSnapshot } from "../db/types";
import { DEFAULT_CRM_EXCLUDE } from "./crm-lifecycle";
import { linkedinCompanyUrl, merchantName, nonProdHost } from "./export";
import { PLAY_BY_SLUG } from "./plays";
import {
  datasetMatches, findAudiences, getAudience, ingestCompanies, listDatasets, primerCount, primerIngestKey, primerKey, PrimerError,
  type PrimerAudience, type PrimerCompany,
} from "./primer";
import { exportRows } from "./query";

// Daily push of an ad play to Primer (optional, needs PRIMER_API_KEY). The play's live filter set is the list;
// Primer gets it as a company dataset, and the Primer audience (built once by a marketer in the Primer UI) targets
// people at those companies.
//
// Primer's ingest API only upserts. A domain that leaves the list (became a customer or open deal, store turned a
// year old, sales estimate fell under $2M) can't be deleted from the dataset, so each one gets two writes:
//   • its full record into the EXITS dataset, which the audience excludes (the documented way to suppress), and
//   • a cleared record (id + name, no domain or LinkedIn) into the main dataset, so it no longer matches there.
// A domain that comes back gets the mirror image. Cleared records are sent separately and best-effort: if Primer
// rejects id-only rows, the exits dataset still does the job.
//
// Guard: a run that would drop more than half the live list (and over 50 accounts) is refused as a likely data
// outage, like crm-daily refusing on a thin warehouse. `--force` overrides it.

export const AUDIENCE_SYNC_APPROVAL =
  "Standing approval: keep this ad play's live account list in its Primer audience, updated once a day, for Meta and paid social ads.";

/** The syncs to keep. Seeded on every run (insert-if-missing), so a new entry here is all it takes. */
export const AUDIENCE_SYNCS = [
  {
    slug: "ads-new-stores-2m",
    primer_audience_name: "New Ecom Stores, TAM warehouse",
    primer_dataset: "tam_new_ecom_stores",
    primer_exit_dataset: "tam_new_ecom_stores_exits",
    approved_by: "admin",
    approval: AUDIENCE_SYNC_APPROVAL,
  },
  {
    slug: "ads-best-fit-ecom-unreached",
    primer_audience_name: "Ecom brands never reached, TAM warehouse",
    primer_dataset: "tam_ecom_never_reached",
    primer_exit_dataset: "tam_ecom_never_reached_exits",
    approved_by: "admin",
    approval: AUDIENCE_SYNC_APPROVAL,
  },
];

const MAX_LIST = 25000;
const EXIT_GUARD_SHARE = 0.5;
const EXIT_GUARD_MIN = 50;

type Log = (m: string) => void;
type Row = Record<string, unknown>;

export async function ensureSyncs(db: Kysely<Database>): Promise<void> {
  for (const s of AUDIENCE_SYNCS) {
    await db.insertInto("ad_audience_syncs").values(s).onConflict((oc) => oc.column("slug").doNothing()).execute();
  }
}

function toRecord(r: Row): PrimerCompany | null {
  const domain = String(r.domain ?? "").toLowerCase();
  if (!domain || r.hosted_store === true || nonProdHost(domain)) return null;
  const rec: PrimerCompany = { id: domain, company_name: merchantName(r.name, domain), company_domain: domain };
  const li = linkedinCompanyUrl(r.linkedin_url);
  if (li) rec.linkedin_url = li;
  if (r.hq_country) rec.country = String(r.hq_country);
  if (r.hq_state) rec.state = String(r.hq_state);
  if (r.hq_city) rec.city = String(r.hq_city);
  return rec;
}

/** Why a domain dropped out of the list, from its current account row (best guess, shown on the Plays page). */
function exitReason(a: Row | undefined, filters: Record<string, unknown>): string {
  if (!a) return "no longer in the TAM";
  if (a.crm_lifecycle && (DEFAULT_CRM_EXCLUDE as string[]).includes(String(a.crm_lifecycle))) return `HubSpot: ${a.crm_lifecycle}`;
  const maxYears = filters.store_age_max_years as number | undefined;
  if (maxYears && a.store_created_date && Date.now() - new Date(a.store_created_date as string).getTime() > maxYears * 365.25 * 864e5) return `store older than ${maxYears} yr`;
  const min = filters.revenue_min as number | undefined;
  if (min && (a.revenue_annual_usd === null || Number(a.revenue_annual_usd) < min)) return `est. sales under $${(min / 1e6).toFixed(0)}M`;
  return "no longer matches the play";
}

export interface SyncResult {
  slug: string; status: string; list_size: number; joined: number; exited: number; returned: number; accepted: number;
  warnings: string[]; sample?: PrimerCompany[];
}

export async function syncAudience(db: Kysely<Database>, slug: string, opts: { dryRun?: boolean; force?: boolean; log?: Log } = {}): Promise<SyncResult> {
  const log = opts.log ?? (() => {});
  const sync = await db.selectFrom("ad_audience_syncs").selectAll().where("slug", "=", slug).executeTakeFirst();
  if (!sync) throw new Error(`No ad audience sync "${slug}"`);
  const play = PLAY_BY_SLUG.get(slug);
  if (!play) throw new Error(`No play "${slug}" in plays.ts`);

  const run = await db.insertInto("ad_audience_runs").values({ sync_slug: slug, status: "running" }).returning("id").executeTakeFirstOrThrow();
  const finish = async (r: SyncResult, error?: string) => {
    await db.updateTable("ad_audience_runs").set({
      finished_at: new Date(), status: r.status, list_size: r.list_size, joined: r.joined, exited: r.exited, returned: r.returned,
      accepted: r.accepted, error: error ?? (r.warnings.length ? r.warnings.join(" | ") : null),
      detail: JSON.stringify({ dataset: sync.primer_dataset, exit_dataset: sync.primer_exit_dataset, warnings: r.warnings }),
    }).where("id", "=", run.id).execute();
    return r;
  };
  const res: SyncResult = { slug, status: "ok", list_size: 0, joined: 0, exited: 0, returned: 0, accepted: 0, warnings: [] };

  try {
    // 1. Today's list, straight from the play's filters (same query as the Plays card and its download).
    const { rows, truncated } = await exportRows(db, play.filters, MAX_LIST);
    if (truncated) throw new Error(`list is over ${MAX_LIST} accounts; refusing to push a partial list`);
    const byDomain = new Map<string, { rec: PrimerCompany; accountId: string }>();
    for (const r of rows as Row[]) {
      const rec = toRecord(r);
      if (rec && !byDomain.has(rec.id)) byDomain.set(rec.id, { rec, accountId: String(r.id) });
    }
    res.list_size = byDomain.size;

    // 2. Diff against what we've sent before.
    const members = await db.selectFrom("ad_audience_members").select(["domain", "exited_at"]).where("sync_slug", "=", slug).execute();
    const active = new Set(members.filter((m) => !m.exited_at).map((m) => m.domain));
    const exitedBefore = new Set(members.filter((m) => m.exited_at).map((m) => m.domain));
    const joined = [...byDomain.keys()].filter((d) => !active.has(d) && !exitedBefore.has(d));
    const returned = [...byDomain.keys()].filter((d) => exitedBefore.has(d));
    const exited = [...active].filter((d) => !byDomain.has(d));
    Object.assign(res, { joined: joined.length, returned: returned.length, exited: exited.length });
    log(`${slug}: ${res.list_size} in the list today; +${joined.length} new, ${returned.length} back, -${exited.length} left`);

    if (!opts.force && active.size >= EXIT_GUARD_MIN && exited.length > active.size * EXIT_GUARD_SHARE) {
      res.status = "refused";
      return await finish(res, `would drop ${exited.length} of ${active.size} live accounts (over half): likely a data outage, not a real change. Rerun with --force if it's real.`);
    }

    // Exit records: the account's current row, for its name and why it left.
    const exitRows = exited.length
      ? await db.selectFrom("accounts").select(["id", "domain", "name", "linkedin_url", "hq_country", "hq_state", "hq_city", "hosted_store", "crm_lifecycle", "store_created_date", "revenue_annual_usd"])
          .where("domain", "in", exited).execute()
      : [];
    const exitByDomain = new Map(exitRows.map((a) => [a.domain, a as unknown as Row]));
    const exitRecords: PrimerCompany[] = exited.map((d) => toRecord(exitByDomain.get(d) ?? { domain: d }) ?? { id: d, company_domain: d });
    const cleared = (d: string, name?: string): PrimerCompany => ({ id: d, company_name: name ?? d });

    if (opts.dryRun) {
      res.status = "dry_run";
      res.sample = [...byDomain.values()].slice(0, 3).map((x) => x.rec);
      return await finish(res);
    }
    const key = primerIngestKey();
    if (!key) {
      res.status = "no_key";
      return await finish(res, "PRIMER_API_KEY is not set; nothing sent. Set it with graphed secrets set PRIMER_API_KEY --value …");
    }

    // 3. Send. The full list goes every day: Primer clears any field missing on a resent id, so partial sends
    //    would blank names and LinkedIn URLs.
    res.accepted += await ingestCompanies(key, sync.primer_dataset, [...byDomain.values()].map((x) => x.rec));
    if (exitRecords.length) res.accepted += await ingestCompanies(key, sync.primer_exit_dataset, exitRecords);
    log(`${slug}: Primer accepted ${res.accepted} records (${sync.primer_dataset} + ${sync.primer_exit_dataset})`);

    // Best-effort mirror writes (see header).
    const bestEffort = async (dataset: string, recs: PrimerCompany[], what: string) => {
      if (!recs.length) return;
      try { await ingestCompanies(key, dataset, recs); } catch (e) {
        res.warnings.push(`clearing ${recs.length} ${what} in ${dataset} failed (the exits dataset still excludes them): ${e instanceof Error ? e.message : e}`);
      }
    };
    await bestEffort(sync.primer_dataset, exitRecords.map((r) => cleared(r.id, r.company_name)), "exited accounts");
    await bestEffort(sync.primer_exit_dataset, returned.map((d) => cleared(d, byDomain.get(d)?.rec.company_name)), "returning accounts");

    // 4. Remember what Primer now holds.
    await db.transaction().execute(async (trx) => {
      const now = new Date();
      const vals = [...byDomain.entries()].map(([domain, x]) => ({ sync_slug: slug, domain, account_id: x.accountId, last_in_list_at: now, exited_at: null, exit_reason: null }));
      for (let i = 0; i < vals.length; i += 1000) {
        await trx.insertInto("ad_audience_members").values(vals.slice(i, i + 1000))
          .onConflict((oc) => oc.columns(["sync_slug", "domain"]).doUpdateSet({
            account_id: sql`excluded.account_id`, last_in_list_at: sql`excluded.last_in_list_at`, exited_at: null, exit_reason: null,
          })).execute();
      }
      for (const d of exited) {
        await trx.updateTable("ad_audience_members").set({ exited_at: now, exit_reason: exitReason(exitByDomain.get(d), play.filters as Record<string, unknown>) })
          .where("sync_slug", "=", slug).where("domain", "=", d).execute();
      }
    });
    return await finish(res);
  } catch (e) {
    res.status = "error";
    return await finish(res, e instanceof Error ? e.message : String(e));
  }
}

/**
 * Reads the Primer audience + both datasets and stores a snapshot for the Plays page. Needs a key with audience
 * access; an ingest-only key gets 401/403 here, which is recorded and shown, never fatal.
 */
export async function refreshPrimerStatus(db: Kysely<Database>, slug: string, log: Log = () => {}): Promise<PrimerStatusSnapshot | null> {
  const sync = await db.selectFrom("ad_audience_syncs").selectAll().where("slug", "=", slug).executeTakeFirstOrThrow();
  const key = primerKey();
  const fail = async (msg: string) => {
    await db.updateTable("ad_audience_syncs").set({ primer_status_error: msg, updated_at: new Date() }).where("slug", "=", slug).execute();
    log(`${slug}: Primer status unavailable: ${msg}`);
    return null;
  };
  if (!key) return fail("PRIMER_API_KEY is not set");
  try {
    let aud: PrimerAudience | null = null;
    if (sync.primer_audience_id) aud = await getAudience(key, sync.primer_audience_id);
    else {
      // Primer may prefix the org name, so match on "contains", and prefer an exact match.
      const want = sync.primer_audience_name.toLowerCase();
      const found = (await findAudiences(key, sync.primer_audience_name)).filter((a) => !a.isArchived && a.status?.toLowerCase() !== "archived");
      const hit = found.find((a) => a.name.toLowerCase() === want) ?? found.find((a) => a.name.toLowerCase().includes(want));
      if (hit) aud = await getAudience(key, hit.id);
    }
    const datasets = (await listDatasets(key)).filter((d) => datasetMatches(d, sync.primer_dataset) || datasetMatches(d, sync.primer_exit_dataset));
    const snap: PrimerStatusSnapshot = {
      audience: aud ? {
        id: aud.id, name: aud.name, status: aud.status ?? null, sub_status: aud.subStatus ?? null, is_live: aud.isLive === true || aud.status?.toLowerCase() === "live",
        has_error: aud.hasError === true, errors: aud.errors ?? null,
        // GET /audiences/:id returns {meta: true, …}; the list endpoint returns ["meta", …].
        destinations: Array.isArray(aud.destinations) ? (aud.destinations as string[]) : Object.entries(aud.destinations ?? {}).filter(([, on]) => on).map(([k]) => k),
        synced_destinations: aud.syncedDestinations ?? null, companies: primerCount(aud.companies), people: primerCount(aud.people),
        last_ad_platform_sync: aud.lastAdPlatformSync ?? null, last_updated_at: aud.lastUpdatedAt ?? null,
      } : null,
      datasets: datasets.map((d) => ({
        name: d.name, id: d.id, status: d.status ?? null, records: d.inputCount ?? null, valid: d.validCount ?? null,
        active_audiences: d.activeAudiences ?? null, synced_at: d.syncedAt ?? null, stats: d.stats ?? null,
      })),
    };
    await db.updateTable("ad_audience_syncs").set({
      primer_status: JSON.stringify(snap), primer_status_at: new Date(), primer_status_error: aud ? null : `no Primer audience named "${sync.primer_audience_name}"`,
      primer_audience_id: aud?.id ?? sync.primer_audience_id, updated_at: new Date(),
    }).where("slug", "=", slug).execute();
    log(`${slug}: Primer audience ${aud ? `"${aud.name}" ${aud.status ?? "?"}${snap.audience?.is_live ? " (live)" : ""}` : "not found"}; ${datasets.length} dataset(s)`);
    return snap;
  } catch (e) {
    if (e instanceof PrimerError && (e.status === 401 || e.status === 403)) return fail(`the Primer key can't read audiences (HTTP ${e.status}); pushes still work if it's an ingest key`);
    return fail(e instanceof Error ? e.message : String(e));
  }
}

/** For the Plays page: each sync with its latest run. Read-only. */
export async function audienceSyncOverview(db: Kysely<Database>) {
  const syncs = await db.selectFrom("ad_audience_syncs").selectAll().orderBy("created_at").execute();
  if (!syncs.length) return [];
  const runs = await db.selectFrom("ad_audience_runs").selectAll()
    .where("id", "in", db.selectFrom("ad_audience_runs").select(sql<string>`max(id)`.as("id")).groupBy("sync_slug"))
    .execute();
  const lastOk = await db.selectFrom("ad_audience_runs").select(["sync_slug", sql<Date>`max(finished_at)`.as("at")])
    .where("status", "=", "ok").groupBy("sync_slug").execute();
  const live = await db.selectFrom("ad_audience_members").select(["sync_slug", sql<number>`count(*)::int`.as("n")])
    .where("exited_at", "is", null).groupBy("sync_slug").execute();
  return syncs.map((s) => ({
    ...s,
    lastRun: runs.find((r) => r.sync_slug === s.slug) ?? null,
    lastOkAt: lastOk.find((r) => r.sync_slug === s.slug)?.at ?? null,
    inPrimer: live.find((r) => r.sync_slug === s.slug)?.n ?? 0,
  }));
}
