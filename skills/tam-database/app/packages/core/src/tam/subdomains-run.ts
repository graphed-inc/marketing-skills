import { sql, type Kysely } from "kysely";
import type { Database } from "../db/types";
import { MANY_CHILDREN_THRESHOLD, classifySubdomain, isCommonPrefix, splitDomain, type Classification, type SubdomainClass, type SubdomainSide } from "./subdomains";

// Plan / apply / undo for the subdomain cleanup. Never deletes or merges accounts.
//   hosted       hosted_store = true (separate business; hidden from exports and audiences)
//   brand_alias  tam_status = 'alias', alias_of = parent id, child domain appended to parent.aliases
//   institution / standalone   reported only
// Undo state for hosted flags lives in app_settings.subdomains_hosted_ids (written in the same transaction as the flag);
// aliases are identified by alias_of itself.

type DB = Kysely<Database>;
export const HOSTED_IDS_KEY = "subdomains_hosted_ids";

export interface PlannedRow {
  id: string;
  domain: string;
  parentId: string | null;
  parentDomain: string;
  cls: Classification;
  childRevenue: number | null;
  parentRevenue: number | null;
}

export interface SubdomainPlan {
  rows: PlannedRow[];
  counts: Record<SubdomainClass, number>;
  childRicher: number;
  /** roots with more unrelated (non-common-prefix) subdomain accounts than the threshold */
  manyChildren: { root: string; uncommon: number; total: number; inTam: boolean }[];
  /** active accounts that are subdomains but already hosted_store = true (skipped) */
  alreadyHosted: number;
}

type Row = { id: string; domain: string; tam_segment: string | null; name: string | null; crm_company_id: string | null; revenue_annual_usd: string | null; hosted_store: boolean };
const side = (r: Row): SubdomainSide => ({ domain: r.domain, segment: r.tam_segment, name: r.name, crmCompanyId: r.crm_company_id, revenueUsd: r.revenue_annual_usd == null ? null : Number(r.revenue_annual_usd) });

/** Read-only. Loads active subdomain accounts and their active registrable-domain parents, then classifies. */
export async function planSubdomains(db: DB): Promise<SubdomainPlan> {
  const cand = await sql<Row>`
    select id, domain, tam_segment, name, crm_company_id, revenue_annual_usd, hosted_store from accounts
    where tam_status = 'active' and alias_of is null and domain ~ '^[^.]+\\.[^.]+\\.[^.]+'`.execute(db);
  const kids = cand.rows.map((r) => ({ r, info: splitDomain(r.domain) })).filter((k) => k.info.isSubdomain);
  const alreadyHosted = kids.filter((k) => k.r.hosted_store).length;
  const todo = kids.filter((k) => !k.r.hosted_store);

  const uncommon = new Map<string, number>();
  const total = new Map<string, number>();
  for (const k of kids) {
    total.set(k.info.root, (total.get(k.info.root) ?? 0) + 1);
    if (!isCommonPrefix(k.info.prefix)) uncommon.set(k.info.root, (uncommon.get(k.info.root) ?? 0) + 1);
  }
  const roots = [...new Set(todo.map((k) => k.info.root))];
  const parents = new Map<string, Row>();
  for (let i = 0; i < roots.length; i += 5000) {
    const res = await sql<Row>`
      select id, domain, tam_segment, name, crm_company_id, revenue_annual_usd, hosted_store from accounts
      where tam_status = 'active' and domain = any(${roots.slice(i, i + 5000)}::text[])`.execute(db);
    for (const p of res.rows) parents.set(p.domain, p);
  }

  const counts: Record<SubdomainClass, number> = { hosted: 0, brand_alias: 0, institution: 0, standalone: 0 };
  let childRicher = 0;
  const rows: PlannedRow[] = todo.map(({ r, info }) => {
    const p = parents.get(info.root) ?? null;
    const cls = classifySubdomain({ child: side(r), parent: p ? side(p) : null, uncommonSiblings: uncommon.get(info.root) ?? 0 });
    counts[cls.class]++;
    if (cls.childRicher) childRicher++;
    return { id: r.id, domain: r.domain, parentId: p?.id ?? null, parentDomain: info.root, cls, childRevenue: side(r).revenueUsd ?? null, parentRevenue: p ? side(p).revenueUsd ?? null : null };
  });
  const manyChildren = [...uncommon.entries()]
    .filter(([, n]) => n > MANY_CHILDREN_THRESHOLD)
    .map(([root, n]) => ({ root, uncommon: n, total: total.get(root) ?? n, inTam: parents.has(root) }))
    .sort((a, b) => b.uncommon - a.uncommon);
  return { rows, counts, childRicher, manyChildren, alreadyHosted };
}

export interface ApplyResult { hostedSet: number; aliased: number; batches: number }

/** Applies hosted flags and aliases in batches, one transaction each. Safe to re-run (already-applied rows no longer load). */
export async function applySubdomains(db: DB, plan: SubdomainPlan, opts: { batch?: number; log?: (m: string) => void } = {}): Promise<ApplyResult> {
  const size = opts.batch ?? 500;
  const log = opts.log ?? (() => {});
  const hosted = plan.rows.filter((r) => r.cls.class === "hosted");
  const aliases = plan.rows.filter((r) => r.cls.class === "brand_alias" && r.parentId);
  const out: ApplyResult = { hostedSet: 0, aliased: 0, batches: 0 };

  for (let i = 0; i < hosted.length; i += size) {
    const ids = hosted.slice(i, i + size).map((r) => r.id);
    await db.transaction().execute(async (trx) => {
      const res = await sql<{ id: string }>`update accounts set hosted_store = true, updated_at = now() where id = any(${ids}::bigint[]) and not hosted_store and tam_status = 'active' returning id`.execute(trx);
      const done = res.rows.map((r) => r.id);
      if (done.length) {
        await sql`insert into app_settings (key, value) values (${HOSTED_IDS_KEY}, ${JSON.stringify(done)}::jsonb)
          on conflict (key) do update set value = app_settings.value || excluded.value, updated_at = now()`.execute(trx);
      }
      out.hostedSet += done.length;
    });
    out.batches++;
    log(`hosted ${Math.min(i + size, hosted.length)}/${hosted.length}`);
  }

  for (let i = 0; i < aliases.length; i += size) {
    const part = aliases.slice(i, i + size);
    await db.transaction().execute(async (trx) => {
      const res = await sql<{ id: string; domain: string; alias_of: string }>`
        update accounts c set alias_of = v.pid, tam_status = 'alias', updated_at = now()
        from unnest(${part.map((r) => r.id)}::bigint[], ${part.map((r) => r.parentId!)}::bigint[]) as v(cid, pid)
        where c.id = v.cid and c.tam_status = 'active' and c.alias_of is null and v.cid <> v.pid
        returning c.id, c.domain, c.alias_of`.execute(trx);
      if (res.rows.length) {
        await sql`
          update accounts p set aliases = array(select distinct e from unnest(p.aliases || g.ds) e order by e), updated_at = now()
          from (select alias_of as pid, array_agg(domain) as ds from unnest(${res.rows.map((r) => r.id)}::bigint[], ${res.rows.map((r) => r.alias_of)}::bigint[], ${res.rows.map((r) => r.domain)}::text[]) as u(id, alias_of, domain) group by alias_of) g
          where p.id = g.pid`.execute(trx);
      }
      out.aliased += res.rows.length;
    });
    out.batches++;
    log(`aliased ${Math.min(i + size, aliases.length)}/${aliases.length}`);
  }
  return out;
}

export interface UndoResult { unaliased: number; hostedCleared: number }

/** Reverses everything apply did: aliases back to active (domains removed from parents), hosted flags cleared. */
export async function undoSubdomains(db: DB, opts: { log?: (m: string) => void } = {}): Promise<UndoResult> {
  const log = opts.log ?? (() => {});
  const out: UndoResult = { unaliased: 0, hostedCleared: 0 };
  await db.transaction().execute(async (trx) => {
    await sql`
      update accounts p set aliases = array(select e from unnest(p.aliases) e where e <> all(g.ds)), updated_at = now()
      from (select alias_of as pid, array_agg(domain) as ds from accounts where alias_of is not null group by alias_of) g
      where p.id = g.pid`.execute(trx);
    const r = await sql`update accounts set alias_of = null, tam_status = case when tam_status = 'alias' then 'active' else tam_status end, updated_at = now() where alias_of is not null`.execute(trx);
    out.unaliased = Number(r.numAffectedRows ?? 0);
    log(`aliases reversed: ${out.unaliased}`);
    const s = await sql<{ value: string[] }>`select value from app_settings where key = ${HOSTED_IDS_KEY}`.execute(trx);
    const ids = s.rows[0]?.value ?? [];
    for (let i = 0; i < ids.length; i += 5000) {
      const h = await sql`update accounts set hosted_store = false, updated_at = now() where id = any(${ids.slice(i, i + 5000)}::bigint[]) and hosted_store`.execute(trx);
      out.hostedCleared += Number(h.numAffectedRows ?? 0);
    }
    await sql`delete from app_settings where key = ${HOSTED_IDS_KEY}`.execute(trx);
    log(`hosted flags cleared: ${out.hostedCleared}`);
  });
  return out;
}

/** Deterministic-ish sample for the dry run. */
export function samplePlan(rows: PlannedRow[], cls: SubdomainClass, n = 25, rand: () => number = Math.random): PlannedRow[] {
  const pool = rows.filter((r) => r.cls.class === cls);
  for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
  return pool.slice(0, n);
}
