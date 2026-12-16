import { createHash } from "node:crypto";
import { sql, type Kysely } from "kysely";
import type { Database, Provenance } from "../db/types";
import { ADAPTERS, ADAPTER_BY_KEY, GROUPS, type AccountForEnrichment, type Adapter, type Group, type ParseResult } from "./adapters";
import { refreshCurrent } from "./current";
import { FIELD_BY_KEY, precedenceFor } from "./fields";

// Admin-only, bounded, budgeted enrichment.
//
//   plan     freeze accounts + requested groups → dry run: covered / stale / missing,
//            provider per account, cached runs reused, estimated + worst-case $ (no calls)
//   approve  record the approver's words verbatim with a hard cap (spend_approvals)
//   run      reserve budget transactionally per call (job cap, daily, monthly, kill switch),
//            start with an idempotency key, persist trn_ id BEFORE waiting, parse → observations
//   resume   poll the same trn_ ids after a timeout/crash — never starts a second billed run
//   settle   fetch billed usage for runs whose billing was still pending
//
// Team reads never come here: nothing in query.ts/export.ts imports this module.

export interface ToolsClient {
  start(tool: string, input?: object, options?: { idempotencyKey?: string }): Promise<{ id: string }>;
  get(runId: string): Promise<{ id: string; status: string; statusMessage?: string | null; billedMicros: number | null }>;
  wait(runId: string, options?: { timeoutSeconds?: number }): Promise<{ id: string; status: string; statusMessage?: string | null; billedMicros: number | null }>;
  downloadResult<T = unknown>(runId: string): Promise<T>;
}

/** 10,000 micros = 1 credit = 1¢ (Graphed CLI MICROS_PER_CREDIT) → micros are micro-dollars. */
export const usdFromMicros = (m: number) => m / 1_000_000;

type DB = Kysely<Database>;
const LOCK_KEY = 731_001; // advisory lock serializing budget reservations

const round4 = (n: number) => Math.round(n * 10000) / 10000;

function workKey(accountId: string, adapter: Adapter, groups: Group[], now = Date.now()): string {
  const window = Math.min(...groups.map((g) => GROUPS[g].freshnessDays));
  const bucket = Math.floor(now / 86400000 / window);
  return createHash("sha256").update(`${accountId}|${adapter.key}|v${adapter.inputVersion}|${[...groups].sort().join(",")}|w${window}:${bucket}`).digest("hex").slice(0, 40);
}

export interface PlanOptions {
  accountIds: string[];
  groups: Group[];
  createdBy: string;
  stage?: "trial_1" | "trial_10" | "batch" | "account_request";
  /** ignore freshness: re-fetch even covered groups */
  force?: boolean;
  refreshRequestId?: string | null;
  now?: number;
}

export interface PlanSummary {
  jobId: string;
  accounts: number;
  groups: Group[];
  perAccount: { accountId: string; domain: string; covered: Group[]; checkedRecently: Group[]; fetch: { adapter: string; groups: Group[]; decision: string; estUsd: number }[]; noAdapter: Group[] }[];
  fetchCalls: number;
  cachedCalls: number;
  byAdapter: Record<string, { calls: number; estUsd: number; maxUsd: number; toolId: string }>;
  estUsd: number;
  maxUsd: number;
  excluded: string[];
}

export async function planEnrichment(db: DB, opts: PlanOptions): Promise<PlanSummary> {
  const now = opts.now ?? Date.now();
  const ids = [...new Set(opts.accountIds)].filter((id) => /^\d+$/.test(id));
  if (ids.length === 0) throw new Error("No accounts selected.");
  if (opts.groups.length === 0 || opts.groups.some((g) => !GROUPS[g])) throw new Error(`groups must be from: ${Object.keys(GROUPS).join(", ")}`);
  const accounts = await db.selectFrom("accounts").select(["id", "domain", "name", "platform", "hosted_store", "tam_segment", "instagram_url", "provenance"]).where("id", "in", ids).execute();
  const missingIds = ids.filter((id) => !accounts.some((a) => a.id === id));
  const recentRuns = await db
    .selectFrom("provider_runs")
    .select(["id", "account_id", "adapter", "status", "work_key", "finished_at", "attempts"])
    .where("account_id", "in", ids)
    .execute();

  const perAccount: PlanSummary["perAccount"] = [];
  const items: { account_id: string; adapter: string | null; groups: Group[]; decision: string; provider_run_id: string | null; est_usd: number; max_usd: number }[] = [];
  const byAdapter: PlanSummary["byAdapter"] = {};
  let estUsd = 0;
  let maxUsd = 0;
  let fetchCalls = 0;
  let cachedCalls = 0;

  for (const a of accounts) {
    const prov = (a.provenance ?? {}) as Record<string, Provenance>;
    const covered: Group[] = [];
    const checkedRecently: Group[] = [];
    let todo: Group[] = [];
    for (const g of opts.groups) {
      const fresh = GROUPS[g].fields.some((f) => prov[f] && now - Date.parse(prov[f].at) < GROUPS[g].freshnessDays * 86400000);
      if (fresh && !opts.force) { covered.push(g); continue; }
      // A recent run that looked and found nothing is a supported "checked" — don't re-buy it.
      const checked = recentRuns.some((r) => r.account_id === a.id && r.status === "parsed" && r.finished_at && now - r.finished_at.getTime() < GROUPS[g].freshnessDays * 86400000 && ADAPTER_BY_KEY.get(r.adapter)?.groups.includes(g));
      if (checked && !opts.force) { checkedRecently.push(g); continue; }
      todo.push(g);
    }
    const acc: AccountForEnrichment = { id: a.id, domain: a.domain, name: a.name, platform: a.platform, hosted_store: a.hosted_store, tam_segment: a.tam_segment, instagram_url: a.instagram_url };
    const fetch: PlanSummary["perAccount"][number]["fetch"] = [];
    // Greedy cheapest-per-group cover; stop the waterfall once every requested group has a provider.
    while (todo.length) {
      const wanted = (ad: Adapter) => ad.groups.filter((g) => todo.includes(g) && (ad.covers?.(acc, g) ?? true));
      const candidates = ADAPTERS.filter((ad) => ad.applies(acc) && wanted(ad).length > 0);
      if (!candidates.length) break;
      candidates.sort((x, y) => x.unitUsd / wanted(x).length - y.unitUsd / wanted(y).length);
      const ad = candidates[0];
      const gs = wanted(ad);
      const key = workKey(a.id, ad, gs, now);
      const existing = recentRuns.find((r) => r.work_key === key);
      let decision = "fetch";
      if (existing && ["parsed", "ready"].includes(existing.status)) decision = "cached";
      else if (existing && ["reserved", "started"].includes(existing.status)) decision = "shared";
      const itemEst = decision === "fetch" ? ad.unitUsd : 0;
      const itemMax = decision === "fetch" ? ad.maxUsd : 0;
      // A failed run is NOT linked here: runJob only goes through reserve() (which re-opens it as attempt n+1) when
      // the item has no run. Linking it made drive() return "failed" without a call, attempts never rose, and
      // callers that re-plan until nothing is left (instagram followers) looped on the same accounts forever.
      items.push({ account_id: a.id, adapter: ad.key, groups: gs, decision, provider_run_id: existing && existing.status !== "failed" ? existing.id : null, est_usd: itemEst, max_usd: itemMax });
      fetch.push({ adapter: ad.key, groups: gs, decision, estUsd: itemEst });
      if (decision === "fetch") {
        fetchCalls++;
        byAdapter[ad.key] ??= { calls: 0, estUsd: 0, maxUsd: 0, toolId: ad.toolId };
        byAdapter[ad.key].calls++;
        byAdapter[ad.key].estUsd = round4(byAdapter[ad.key].estUsd + ad.unitUsd);
        byAdapter[ad.key].maxUsd = round4(byAdapter[ad.key].maxUsd + ad.maxUsd);
        estUsd += ad.unitUsd;
        maxUsd += ad.maxUsd;
      } else cachedCalls++;
      todo = todo.filter((g) => !gs.includes(g));
    }
    for (const g of covered) items.push({ account_id: a.id, adapter: null, groups: [g], decision: "covered", provider_run_id: null, est_usd: 0, max_usd: 0 });
    for (const g of checkedRecently) items.push({ account_id: a.id, adapter: null, groups: [g], decision: "covered", provider_run_id: null, est_usd: 0, max_usd: 0 });
    if (todo.length) items.push({ account_id: a.id, adapter: null, groups: todo, decision: "no_adapter", provider_run_id: null, est_usd: 0, max_usd: 0 });
    perAccount.push({ accountId: a.id, domain: a.domain, covered, checkedRecently, fetch, noAdapter: todo });
  }

  const plan = { perAccount, byAdapter, excluded: missingIds.map((id) => `account ${id}: not found`) };
  const job = await db
    .insertInto("enrichment_jobs")
    .values({ stage: opts.stage ?? "batch", account_ids: ids, groups: opts.groups, plan: JSON.stringify(plan), est_usd: round4(estUsd), max_usd: round4(maxUsd), created_by: opts.createdBy, refresh_request_id: opts.refreshRequestId ?? null })
    .returning("id")
    .executeTakeFirstOrThrow();
  if (items.length) await db.insertInto("enrichment_job_items").values(items.map((i) => ({ ...i, job_id: job.id }))).execute();
  return { jobId: job.id, accounts: accounts.length, groups: opts.groups, perAccount, fetchCalls, cachedCalls, byAdapter, estUsd: round4(estUsd), maxUsd: round4(maxUsd), excluded: plan.excluded };
}

export async function approveJob(db: DB, jobId: string, a: { capUsd: number; by: string; approvalText: string }): Promise<{ approvalId: string; warning: string | null }> {
  const job = await db.selectFrom("enrichment_jobs").selectAll().where("id", "=", jobId).executeTakeFirstOrThrow();
  if (job.status !== "planned") throw new Error(`Job ${jobId} is ${job.status}; only planned jobs can be approved.`);
  if (!(a.capUsd > 0)) throw new Error("Cap must be > 0.");
  if (!a.approvalText.trim()) throw new Error("Record the approver's words (approvalText).");
  const approval = await db
    .insertInto("spend_approvals")
    .values({ stage: job.stage, scope: JSON.stringify({ job_id: jobId, accounts: job.account_ids.length, account_ids: job.account_ids, groups: job.groups }), est_usd: job.est_usd, cap_usd: a.capUsd, approved_by: a.by, approval_text: a.approvalText })
    .returning("id")
    .executeTakeFirstOrThrow();
  await db.updateTable("enrichment_jobs").set({ status: "approved", cap_usd: a.capUsd, approval_id: approval.id }).where("id", "=", jobId).execute();
  const warning = a.capUsd < Number(job.max_usd) ? `Cap $${a.capUsd} is below the plan's worst case $${job.max_usd}; the run will stop dispatching before the cap could be exceeded.` : null;
  return { approvalId: approval.id, warning };
}

async function setting(db: DB, key: string): Promise<unknown> {
  const r = await db.selectFrom("app_settings").select("value").where("key", "=", key).executeTakeFirst();
  return r?.value;
}

/** Committed $ = settled billed + worst case of anything not yet settled. */
const COMMITTED = sql<string>`coalesce(sum(case when billing_settled then coalesce(billed_usd, 0) else max_usd end), 0)`;

/**
 * Why one more call of up to `maxUsd` may not start (kill switch, job cap, daily/monthly limits), or null.
 * Call inside the transaction holding the budget advisory lock.
 */
async function budgetBlock(trx: DB, jobId: string, maxUsd: number): Promise<string | null> {
  if ((await setting(trx, "paid_enrichment_enabled")) !== true) return PAID_OFF;
  const job = await trx.selectFrom("enrichment_jobs").select(["cap_usd", "status"]).where("id", "=", jobId).executeTakeFirstOrThrow();
  if (job.cap_usd === null) return "job has no approved cap";
  const jobCommitted = Number((await trx.selectFrom("provider_runs").select(COMMITTED.as("c")).where("first_job_id", "=", jobId).executeTakeFirstOrThrow()).c);
  if (jobCommitted + maxUsd > Number(job.cap_usd) + 1e-9) return `job cap $${job.cap_usd} reached (committed $${round4(jobCommitted)}, next call up to $${maxUsd})`;
  return limitsBlock(trx, maxUsd);
}

const PAID_OFF = "paid enrichment is disabled (app_settings.paid_enrichment_enabled = false)";

/** Why spending up to `maxUsd` more today / this month would pass the team's spend limits, or null. */
async function limitsBlock(trx: DB, maxUsd: number): Promise<string | null> {
  const { limits, day, month } = await spendSoFar(trx);
  if (day + maxUsd > (limits.daily ?? 0) + 1e-9) return `daily limit $${limits.daily ?? 0} reached (committed today $${round4(day)})`;
  if (month + maxUsd > (limits.monthly ?? 0) + 1e-9) return `monthly limit $${limits.monthly ?? 0} reached (committed this month $${round4(month)})`;
  return null;
}

/**
 * Committed spend today and this month against the team's limits: provider runs (settled, or worst case while
 * unsettled) plus model calls (call-intel note reads, the request planner), which run outside provider_runs.
 */
async function spendSoFar(db: DB): Promise<{ limits: Record<string, number>; day: number; month: number }> {
  const limits = Object.fromEntries((await db.selectFrom("spend_limits").selectAll().execute()).map((l) => [l.scope, Number(l.cap_usd)]));
  const since = async (unit: "day" | "month") => {
    const runs = Number((await db.selectFrom("provider_runs").select(COMMITTED.as("c")).where("created_at", ">=", sql<Date>`date_trunc(${unit}, now())`).executeTakeFirstOrThrow()).c);
    const models = await sql<{ c: string | null }>`
      select (select coalesce(sum(usd), 0) from call_extractions where extracted_at >= date_trunc(${unit}, now()))
           + (select coalesce(sum((result->>'llmUsd')::numeric), 0) from refresh_requests
               where created_at >= date_trunc(${unit}, now()) and jsonb_typeof(result->'llmUsd') = 'number') as c`.execute(db);
    return runs + Number(models.rows[0]?.c ?? 0);
  };
  // Money held for model calls in flight counts in full until it is released (a crashed run's hold expires).
  const held = Number((await sql<{ c: string | null }>`
    select coalesce(sum(max_usd), 0) as c from spend_reservations where created_at > now() - interval '6 hours'`.execute(db)).rows[0]?.c ?? 0);
  return { limits, day: (await since("day")) + held, month: (await since("month")) + held };
}

/**
 * The same kill switch and daily / monthly limits for a paid call that is not a provider run (a model call:
 * call intel, the request planner). `usd` is what is left to spend today and this month (the smaller of the two);
 * `blocked` says why nothing may be spent. A fresh install (switch off, limits 0) spends nothing.
 */
export async function paidSpendRoom(db: DB): Promise<{ blocked: string | null; usd: number }> {
  if ((await setting(db, "paid_enrichment_enabled")) !== true) return { blocked: PAID_OFF, usd: 0 };
  const { limits, day, month } = await spendSoFar(db);
  const dayLeft = (limits.daily ?? 0) - day;
  const monthLeft = (limits.monthly ?? 0) - month;
  if (dayLeft <= 1e-9) return { blocked: `daily limit $${limits.daily ?? 0} reached (committed today $${round4(day)})`, usd: 0 };
  if (monthLeft <= 1e-9) return { blocked: `monthly limit $${limits.monthly ?? 0} reached (committed this month $${round4(month)})`, usd: 0 };
  return { blocked: null, usd: round4(Math.min(dayLeft, monthLeft)) };
}

/**
 * Hold money for a model call before it starts, under the same lock as provider-run reservations: up to `wantUsd`,
 * or less if that is all that is left, but never under `minUsd`. Release it once the real cost is saved.
 */
export async function reserveModelSpend(db: DB, purpose: string, wantUsd: number, minUsd: number): Promise<{ id: string; usd: number } | { blocked: string }> {
  return db.transaction().execute(async (trx) => {
    await sql`select pg_advisory_xact_lock(${LOCK_KEY})`.execute(trx);
    const room = await paidSpendRoom(trx as unknown as DB);
    if (room.blocked) return { blocked: room.blocked };
    const usd = round4(Math.min(wantUsd, room.usd));
    if (usd + 1e-9 < minUsd) return { blocked: `only $${room.usd} left under the spend limits (this call can cost up to $${minUsd})` };
    const row = await trx.insertInto("spend_reservations").values({ purpose, max_usd: usd }).returning("id").executeTakeFirstOrThrow();
    return { id: row.id, usd };
  });
}

export async function releaseModelSpend(db: DB, id: string): Promise<void> {
  await db.deleteFrom("spend_reservations").where("id", "=", id).execute();
}

/** Why a model call of up to `maxUsd` may not start now, or null (see paidSpendRoom). */
export async function paidSpendBlock(db: DB, maxUsd: number): Promise<string | null> {
  const room = await paidSpendRoom(db);
  if (room.blocked) return room.blocked;
  return room.usd + 1e-9 < maxUsd ? `only $${room.usd} left under the spend limits (this call can cost up to $${maxUsd})` : null;
}

interface ReserveResult { ok: true; runId: string; shared: boolean }
type ReserveFail = { ok: false; reason: string };

async function reserve(db: DB, jobId: string, item: { id: string; account_id: string; adapter: string; groups: string[] }, adapter: Adapter, acc: AccountForEnrichment): Promise<ReserveResult | ReserveFail> {
  return db.transaction().execute(async (trx) => {
    await sql`select pg_advisory_xact_lock(${LOCK_KEY})`.execute(trx);
    const blocked = await budgetBlock(trx as unknown as DB, jobId, adapter.maxUsd);
    if (blocked) return { ok: false, reason: blocked };

    const key = workKey(item.account_id, adapter, item.groups as Group[]);
    const inserted = await trx
      .insertInto("provider_runs")
      .values({ work_key: key, account_id: item.account_id, adapter: adapter.key, tool_id: adapter.toolId, input: JSON.stringify(adapter.input(acc, item.groups as Group[])), input_version: adapter.inputVersion, idempotency_key: `tam:${key}:a1`, status: "reserved", first_job_id: jobId, est_usd: adapter.unitUsd, max_usd: adapter.maxUsd, attempts: 1 })
      .onConflict((oc) => oc.column("work_key").doNothing())
      .returning("id")
      .executeTakeFirst();
    if (inserted) {
      await trx.updateTable("enrichment_job_items").set({ provider_run_id: inserted.id }).where("id", "=", item.id).execute();
      return { ok: true, runId: inserted.id, shared: false };
    }
    // Someone else (another job / concurrent request) owns this work: share it, don't buy it twice.
    const existing = await trx.selectFrom("provider_runs").select(["id", "status", "attempts", "billing_settled"]).where("work_key", "=", key).executeTakeFirstOrThrow();
    if (existing.status === "failed") {
      // Retry a failed run as a new attempt (new idempotency key), still under this job's budget.
      const attempts = existing.attempts + 1;
      await trx.updateTable("provider_runs").set({ status: "reserved", attempts, idempotency_key: `tam:${key}:a${attempts}`, run_id: null, error: null, first_job_id: jobId, billed_usd: null, billing_settled: false, max_usd: adapter.maxUsd }).where("id", "=", existing.id).execute();
      await trx.updateTable("enrichment_job_items").set({ provider_run_id: existing.id }).where("id", "=", item.id).execute();
      return { ok: true, runId: existing.id, shared: false };
    }
    await trx.updateTable("enrichment_job_items").set({ provider_run_id: existing.id }).where("id", "=", item.id).execute();
    return { ok: true, runId: existing.id, shared: true };
  });
}

/** Provider (or own-scan) results → observations, then current values refresh. runId is null for free checks with no tool run. */
export async function writeObservations(db: DB, runId: string | null, accountId: string, sourceName: string, parsed: Pick<ParseResult, "observations">, kind: "provider" | "bulk_export" = "provider"): Promise<number> {
  const now = new Date().toISOString();
  const rows = parsed.observations
    .filter((o) => FIELD_BY_KEY.has(o.field))
    .map((o) => ({
      account_id: accountId,
      field_key: o.field,
      value: JSON.stringify(o.value),
      source_kind: kind,
      source_name: sourceName,
      precedence: precedenceFor(kind, FIELD_BY_KEY.get(o.field)!),
      observed_at: now,
      event_date: o.eventDate ?? null,
      date_basis: o.eventDate ? "event" : "observed",
      expires_at: null,
      provider_run_id: runId,
      source_url: o.sourceUrl ?? null,
      confidence: o.confidence,
      method: o.method,
      evidence: o.evidence === undefined ? null : JSON.stringify(o.evidence),
    }));
  if (rows.length) await db.insertInto("observations").values(rows).execute();
  await refreshCurrent(db, [accountId]);
  return rows.length;
}

function isTimeout(e: unknown): boolean {
  return !!e && typeof e === "object" && ((e as Error).name === "GraphedTimeoutError" || /timed? ?out/i.test((e as Error).message ?? ""));
}

/** Drives one provider run to a terminal state (or leaves it 'started' on timeout). Never starts twice. */
async function drive(db: DB, client: ToolsClient, runRowId: string, waitSeconds: number): Promise<"parsed" | "failed" | "pending"> {
  let run = await db.selectFrom("provider_runs").selectAll().where("id", "=", runRowId).executeTakeFirstOrThrow();
  const adapter = ADAPTER_BY_KEY.get(run.adapter)!;
  if (run.status === "parsed") return "parsed";
  if (run.status === "failed") return "failed";
  if (run.status === "reserved") {
    try {
      // Same idempotency key on a retry after a crash → Graphed replays the original run instead of billing again.
      const started = await client.start(run.tool_id, run.input as object, { idempotencyKey: run.idempotency_key });
      await db.updateTable("provider_runs").set({ run_id: started.id, status: "started", started_at: new Date() }).where("id", "=", run.id).execute();
    } catch (e) {
      await db.updateTable("provider_runs").set({ status: "failed", error: `start failed: ${(e as Error).message}`, billed_usd: 0, billing_settled: true, finished_at: new Date() }).where("id", "=", run.id).execute();
      return "failed";
    }
    run = await db.selectFrom("provider_runs").selectAll().where("id", "=", runRowId).executeTakeFirstOrThrow();
  }
  if (run.status === "started" && run.run_id) {
    let status;
    try {
      status = await client.wait(run.run_id, { timeoutSeconds: waitSeconds });
    } catch (e) {
      if (isTimeout(e)) return "pending"; // resume later polls this same trn_ id
      throw e;
    }
    const billed = status.billedMicros === null ? null : usdFromMicros(status.billedMicros);
    if (status.status === "failed") {
      await db.updateTable("provider_runs").set({ status: "failed", error: status.statusMessage ?? "provider failed", billed_usd: billed, billing_settled: billed !== null, finished_at: new Date() }).where("id", "=", run.id).execute();
      return "failed";
    }
    if (status.status !== "ready") return "pending";
    const downloaded = await client.downloadResult(run.run_id);
    const result = adapter.compact ? adapter.compact(downloaded) : downloaded;
    await db.updateTable("provider_runs").set({ status: "ready", result: JSON.stringify(result), billed_usd: billed, billing_settled: billed !== null }).where("id", "=", run.id).execute();
    run = await db.selectFrom("provider_runs").selectAll().where("id", "=", runRowId).executeTakeFirstOrThrow();
  }
  if (run.status === "ready") {
    const acc = await db.selectFrom("accounts").select(["id", "domain", "name", "platform", "hosted_store", "tam_segment", "instagram_url"]).where("id", "=", run.account_id).executeTakeFirstOrThrow();
    let parsed: ParseResult;
    try {
      parsed = adapter.parse(run.result, acc);
    } catch (e) {
      parsed = { observations: [], answered: [], notes: [`parse error: ${(e as Error).message}`] };
    }
    const written = await writeObservations(db, run.id, run.account_id!, adapter.toolId, parsed);
    await db.updateTable("provider_runs").set({ status: "parsed", parse_summary: JSON.stringify({ answered: parsed.answered, observations: written, notes: parsed.notes }), finished_at: new Date() }).where("id", "=", run.id).execute();
    return "parsed";
  }
  return "pending";
}

export interface RunOptions { concurrency?: number; waitSeconds?: number; log?: (m: string) => void }

export async function runJob(db: DB, client: ToolsClient, jobId: string, opts: RunOptions = {}) {
  const log = opts.log ?? (() => {});
  const job = await db.selectFrom("enrichment_jobs").selectAll().where("id", "=", jobId).executeTakeFirstOrThrow();
  if (!["approved", "running", "paused"].includes(job.status)) throw new Error(`Job ${jobId} is ${job.status}; it must be approved first.`);
  if (job.approval_id === null || job.cap_usd === null) throw new Error(`Job ${jobId} has no recorded approval.`);
  await db.updateTable("enrichment_jobs").set({ status: "running", started_at: job.started_at ?? new Date() }).where("id", "=", jobId).execute();

  const items = await db.selectFrom("enrichment_job_items").selectAll().where("job_id", "=", jobId).where("decision", "in", ["fetch", "cached", "shared"]).orderBy("id").execute();
  let stopReason: string | null = null;
  const queue = items.filter((i) => !i.outcome || i.outcome === "pending");
  const worker = async () => {
    while (queue.length) {
      const item = queue.shift()!;
      const adapter = ADAPTER_BY_KEY.get(item.adapter!)!;
      if (item.decision === "cached" && item.provider_run_id) {
        await drive(db, client, item.provider_run_id, opts.waitSeconds ?? 600); // parse if ready-but-unparsed; never starts
        await db.updateTable("enrichment_job_items").set({ outcome: "cached" }).where("id", "=", item.id).execute();
        continue;
      }
      let runRowId = item.provider_run_id;
      let outcomeBase = "fresh";
      if (!runRowId) {
        if (stopReason) { await db.updateTable("enrichment_job_items").set({ decision: "skipped_budget", outcome: null }).where("id", "=", item.id).execute(); continue; }
        const acc = await db.selectFrom("accounts").select(["id", "domain", "name", "platform", "hosted_store", "tam_segment", "instagram_url"]).where("id", "=", item.account_id).executeTakeFirstOrThrow();
        const r = await reserve(db, jobId, { id: item.id, account_id: item.account_id, adapter: item.adapter!, groups: item.groups }, adapter, acc);
        if (!r.ok) {
          stopReason = r.reason;
          log(`STOP: ${r.reason}`);
          await db.updateTable("enrichment_job_items").set({ decision: "skipped_budget" }).where("id", "=", item.id).execute();
          continue;
        }
        runRowId = r.runId;
        if (r.shared) outcomeBase = "shared";
      } else {
        outcomeBase = item.outcome === "pending" ? "resumed" : item.decision === "shared" ? "shared" : "fresh";
      }
      const state = await drive(db, client, runRowId, opts.waitSeconds ?? 600);
      const outcome = state === "parsed" ? outcomeBase : state === "failed" ? "failed" : "pending";
      await db.updateTable("enrichment_job_items").set({ outcome }).where("id", "=", item.id).execute();
      log(`  ${item.adapter} account ${item.account_id}: ${outcome}`);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(opts.concurrency ?? 2, 20)) }, worker));
  await settleBilling(db, client);
  const report = await jobReport(db, jobId);
  const pending = report.items.pending > 0;
  await db
    .updateTable("enrichment_jobs")
    .set({ status: pending || stopReason ? "paused" : "done", finished_at: pending ? null : new Date(), report: JSON.stringify({ ...report, stopReason }) })
    .where("id", "=", jobId)
    .execute();
  return { ...report, stopReason };
}

/** Fills in billed usage for runs whose billing had not settled. */
export async function settleBilling(db: DB, client: ToolsClient): Promise<number> {
  const open = await db.selectFrom("provider_runs").select(["id", "run_id"]).where("billing_settled", "=", false).where("run_id", "is not", null).where("status", "in", ["ready", "parsed", "failed"]).execute();
  let n = 0;
  for (const r of open) {
    const s = await client.get(r.run_id!);
    if (s.billedMicros !== null) {
      await db.updateTable("provider_runs").set({ billed_usd: usdFromMicros(s.billedMicros), billing_settled: true }).where("id", "=", r.id).execute();
      n++;
    }
  }
  return n;
}

export async function jobReport(db: DB, jobId: string) {
  const job = await db.selectFrom("enrichment_jobs").selectAll().where("id", "=", jobId).executeTakeFirstOrThrow();
  const rows = await db
    .selectFrom("enrichment_job_items as i")
    .leftJoin("provider_runs as r", "r.id", "i.provider_run_id")
    .select(["i.account_id", "i.adapter", "i.groups", "i.decision", "i.outcome", "i.est_usd", "r.tool_id", "r.status as run_status", "r.billed_usd", "r.billing_settled", "r.max_usd", "r.first_job_id", "r.parse_summary", "r.run_id"])
    .where("i.job_id", "=", jobId)
    .execute();
  const fresh = rows.filter((r) => r.decision === "fetch" && r.first_job_id === jobId && ["fresh", "resumed", "failed", "pending"].includes(r.outcome ?? ""));
  const attemptedAccounts = new Set(fresh.map((r) => r.account_id));
  const requested = job.groups as Group[];
  const answeredByAccount = new Map<string, Set<string>>();
  for (const r of rows) {
    const ans = ((r.parse_summary as { answered?: string[] } | null)?.answered ?? []).filter((g) => requested.includes(g as Group));
    if (r.run_status === "parsed") for (const g of ans) (answeredByAccount.get(r.account_id) ?? answeredByAccount.set(r.account_id, new Set()).get(r.account_id)!).add(g);
  }
  const succeeded = [...attemptedAccounts].filter((a) => (answeredByAccount.get(a)?.size ?? 0) > 0);
  const settled = fresh.filter((r) => r.billing_settled);
  const actual = settled.reduce((s, r) => s + Number(r.billed_usd ?? 0), 0);
  const pendingUsd = fresh.filter((r) => !r.billing_settled && r.run_status !== null).reduce((s, r) => s + Number(r.max_usd ?? 0), 0);
  const est = fresh.reduce((s, r) => s + Number(r.est_usd), 0);
  const byProvider: Record<string, { calls: number; estUsd: number; actualUsd: number; pendingCalls: number }> = {};
  for (const r of fresh) {
    const p = (byProvider[r.tool_id ?? r.adapter ?? "?"] ??= { calls: 0, estUsd: 0, actualUsd: 0, pendingCalls: 0 });
    p.calls++;
    p.estUsd = round4(p.estUsd + Number(r.est_usd));
    if (r.billing_settled) p.actualUsd = round4(p.actualUsd + Number(r.billed_usd ?? 0));
    else p.pendingCalls++;
  }
  const cumulative = await db.selectFrom("provider_runs").select([COMMITTED.as("committed"), sql<string>`coalesce(sum(billed_usd) filter (where billing_settled), 0)`.as("settled")]).executeTakeFirstOrThrow();
  const jobCommitted = Number((await db.selectFrom("provider_runs").select(COMMITTED.as("c")).where("first_job_id", "=", jobId).executeTakeFirstOrThrow()).c);
  const count = (pred: (r: (typeof rows)[number]) => boolean) => rows.filter(pred).length;
  return {
    jobId,
    stage: job.stage,
    groups: requested,
    successDefinition: "an attempted account counts as enriched when at least one requested group came back with a value or a supported answer",
    accounts: {
      selected: job.account_ids.length,
      attempted: attemptedAccounts.size,
      enriched: succeeded.length,
      cachedOrCovered: new Set(rows.filter((r) => ["covered", "cached"].includes(r.decision) || r.outcome === "cached" || r.outcome === "shared").map((r) => r.account_id)).size,
      skippedBudget: new Set(rows.filter((r) => r.decision === "skipped_budget").map((r) => r.account_id)).size,
      noAdapter: new Set(rows.filter((r) => r.decision === "no_adapter").map((r) => r.account_id)).size,
    },
    items: {
      freshCalls: fresh.length,
      cachedCalls: count((r) => r.outcome === "cached" || r.outcome === "shared"),
      failed: count((r) => r.outcome === "failed"),
      pending: count((r) => r.outcome === "pending"),
    },
    usd: {
      estimated: round4(est),
      actualSettled: round4(actual),
      pendingBillingWorstCase: round4(pendingUsd),
      modelUsage: 0, // no LLM calls in this pipeline
      perAttemptedAccount: attemptedAccounts.size ? round4((actual + pendingUsd) / attemptedAccounts.size) : 0,
      perEnrichedAccount: succeeded.length ? round4((actual + pendingUsd) / succeeded.length) : null,
      cap: job.cap_usd === null ? null : Number(job.cap_usd),
      remainingInCap: job.cap_usd === null ? null : round4(Number(job.cap_usd) - jobCommitted),
      cumulativeAllJobsCommitted: round4(Number(cumulative.committed)),
      cumulativeAllJobsSettled: round4(Number(cumulative.settled)),
    },
    byProvider,
    billingFinal: fresh.every((r) => r.billing_settled),
  };
}

export interface AdhocCall {
  /** null only for a lookup that runs before the company has an account (funding-feed name search) */
  accountId: string | null;
  /** provider_runs.adapter label, e.g. "apollo_people_search" (not in the adapter registry) */
  adapter: string;
  toolId: string;
  input: Record<string, unknown>;
  estUsd: number;
  maxUsd: number;
  /** the same input inside this window reuses the stored result instead of buying it again */
  freshnessDays: number;
}

export type AdhocOutcome =
  | { status: "fresh" | "cached"; runId: string; result: unknown; billedUsd: number | null }
  | { status: "blocked" | "failed"; runId: string | null; reason: string };

/**
 * One budgeted call to a tool outside the adapter registry (account requests: contacts, research).
 * Same advisory lock, kill switch, job cap and daily/monthly limits as `reserve`; free tools
 * (maxUsd 0) skip the budget. Waits for the result; the caller parses it.
 */
export async function runAdhoc(db: DB, client: ToolsClient, jobId: string, call: AdhocCall, waitSeconds = 300): Promise<AdhocOutcome> {
  const bucket = Math.floor(Date.now() / 86400000 / call.freshnessDays);
  const key = createHash("sha256").update(`${call.accountId}|${call.adapter}|${call.toolId}|${JSON.stringify(call.input)}|w${call.freshnessDays}:${bucket}`).digest("hex").slice(0, 40);
  const claim = await db.transaction().execute(async (trx) => {
    await sql`select pg_advisory_xact_lock(${LOCK_KEY})`.execute(trx);
    const existing = await trx.selectFrom("provider_runs").select(["id", "status", "attempts", "result"]).where("work_key", "=", key).executeTakeFirst();
    if (existing && ["ready", "parsed"].includes(existing.status)) return { cached: true as const, id: existing.id, result: existing.result };
    if (existing && ["reserved", "started"].includes(existing.status)) return { blocked: "the same lookup is already running" };
    if (call.maxUsd > 0) {
      const blocked = await budgetBlock(trx as unknown as DB, jobId, call.maxUsd);
      if (blocked) return { blocked };
    }
    if (existing) {
      const attempts = existing.attempts + 1;
      await trx.updateTable("provider_runs").set({ status: "reserved", attempts, idempotency_key: `tam:${key}:a${attempts}`, run_id: null, error: null, first_job_id: jobId, billed_usd: null, billing_settled: false, max_usd: call.maxUsd }).where("id", "=", existing.id).execute();
      return { id: existing.id, idem: `tam:${key}:a${attempts}` };
    }
    const row = await trx
      .insertInto("provider_runs")
      .values({ work_key: key, account_id: call.accountId, adapter: call.adapter, tool_id: call.toolId, input: JSON.stringify(call.input), input_version: 1, idempotency_key: `tam:${key}:a1`, status: "reserved", first_job_id: jobId, est_usd: call.estUsd, max_usd: call.maxUsd, attempts: 1 })
      .returning("id")
      .executeTakeFirstOrThrow();
    return { id: row.id, idem: `tam:${key}:a1` };
  });
  if ("blocked" in claim) return { status: "blocked", runId: null, reason: claim.blocked! };
  if ("cached" in claim) return { status: "cached", runId: claim.id, result: claim.result, billedUsd: 0 };

  const fail = async (reason: string, billed: number | null = 0) => {
    await db.updateTable("provider_runs").set({ status: "failed", error: reason, billed_usd: billed, billing_settled: billed !== null, finished_at: new Date() }).where("id", "=", claim.id).execute();
    return { status: "failed" as const, runId: claim.id, reason };
  };
  let started;
  try {
    started = await client.start(call.toolId, call.input, { idempotencyKey: claim.idem });
  } catch (e) {
    return fail(`start failed: ${(e as Error).message}`);
  }
  await db.updateTable("provider_runs").set({ run_id: started.id, status: "started", started_at: new Date() }).where("id", "=", claim.id).execute();
  let status;
  try {
    status = await client.wait(started.id, { timeoutSeconds: waitSeconds });
  } catch (e) {
    if (isTimeout(e)) return { status: "failed", runId: claim.id, reason: "still running at the provider; the next settle picks up its billing" };
    throw e;
  }
  const billed = status.billedMicros === null ? null : usdFromMicros(status.billedMicros);
  if (status.status !== "ready") return fail(status.statusMessage ?? `provider ${status.status}`, billed);
  const result = await client.downloadResult(started.id);
  await db.updateTable("provider_runs").set({ status: "ready", result: JSON.stringify(result), billed_usd: billed, billing_settled: billed !== null }).where("id", "=", claim.id).execute();
  return { status: "fresh", runId: claim.id, result, billedUsd: billed };
}

/** Marks an ad-hoc run parsed once its observations are written. */
export async function markParsed(db: DB, runId: string, summary: { answered: string[]; observations: number; notes: string[] }): Promise<void> {
  await db.updateTable("provider_runs").set({ status: "parsed", parse_summary: JSON.stringify(summary), finished_at: new Date() }).where("id", "=", runId).execute();
}

/**
 * Re-parses stored results of one adapter with the current parser — no provider calls, no spend.
 * The run's previous observations are marked rejected and replaced, then current values refresh.
 */
export async function reparseAdapter(db: DB, adapterKey: string): Promise<{ runs: number; before: number; after: number }> {
  const adapter = ADAPTER_BY_KEY.get(adapterKey);
  if (!adapter) throw new Error(`unknown adapter ${adapterKey}`);
  const runs = await db.selectFrom("provider_runs").select(["id", "account_id", "result"]).where("adapter", "=", adapterKey).where("status", "=", "parsed").execute();
  let before = 0;
  let after = 0;
  for (const run of runs) {
    const acc = await db.selectFrom("accounts").select(["id", "domain", "name", "platform", "hosted_store", "tam_segment", "instagram_url"]).where("id", "=", run.account_id).executeTakeFirstOrThrow();
    let parsed: ParseResult;
    try {
      parsed = adapter.parse(run.result, acc);
    } catch (e) {
      parsed = { observations: [], answered: [], notes: [`parse error: ${(e as Error).message}`] };
    }
    const old = await db.updateTable("observations").set({ status: "rejected" }).where("provider_run_id", "=", run.id).where("status", "=", "active").executeTakeFirst();
    before += Number(old.numUpdatedRows ?? 0);
    const written = await writeObservations(db, run.id, run.account_id!, adapter.toolId, parsed);
    after += written;
    await db.updateTable("provider_runs").set({ parse_summary: JSON.stringify({ answered: parsed.answered, observations: written, notes: parsed.notes, reparsed: new Date().toISOString() }) }).where("id", "=", run.id).execute();
  }
  return { runs: runs.length, before, after };
}

/** Resume a paused/timed-out job: polls existing trn_ ids, dispatches nothing new beyond the plan. */
export async function resumeJob(db: DB, client: ToolsClient, jobId: string, opts: RunOptions = {}) {
  await db.updateTable("enrichment_job_items").set({ outcome: "pending" }).where("job_id", "=", jobId).where("outcome", "=", "pending").execute();
  return runJob(db, client, jobId, opts);
}
