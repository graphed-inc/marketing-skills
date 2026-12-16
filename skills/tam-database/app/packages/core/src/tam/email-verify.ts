import { sql, type Kysely } from "kysely";
import type { Graphed } from "@graphed-inc/sdk";
import type { Database } from "../db/types";
import { approveJob, markParsed, runAdhoc } from "./enrichment";
import { topFilters } from "./priority";
import { where } from "./query";

type DB = Kysely<Database>;

// Email verification for contacts on Top accounts. GetLeads returns work emails but never verifies them. MillionVerifier via Graphed Tools, 0.046 credits ≈ $0.00046
// per email, one budgeted call per address (runAdhoc: cached 90 days, idempotent, kill switch + spend limits apply).
// Runs daily after the why-now refresh, so contacts on accounts that newly reach /top get checked within a day.
export const VERIFY_APPROVAL =
  "Standing approval: verify the emails of contacts on top accounts (MillionVerifier, ~$0.00046/email; capped $5/month). Change VERIFY_MONTHLY_CAP_USD to change it.";
export const VERIFY_ADAPTER = "email_verify";
export const VERIFY_TOOL = "million-verifier:validate";
export const VERIFY_MONTHLY_CAP_USD = 5;
const VERIFY_USD = 0.00046;
const VERIFY_MAX_USD = 0.001;
const FRESH_DAYS = 90;

/**
 * contacts.email_status values after a check. "valid" is safe to send; "catch_all" means the domain accepts every
 * address, so the mailbox can't be confirmed (send, but expect some bounces); "invalid" and "disposable" never go into
 * a sequence export; "unknown" = the server didn't answer.
 */
export function mapResult(r: { result?: string; quality?: string } | null | undefined): string | null {
  switch ((r?.result ?? "").toLowerCase()) {
    case "ok": return "valid";
    case "catch_all": return "catch_all";
    case "invalid": return "invalid";
    case "disposable": return "disposable";
    case "unknown": return "unknown";
    default: return null;
  }
}

async function spentThisMonth(db: DB): Promise<number> {
  const r = await db
    .selectFrom("provider_runs")
    .select(sql<string>`coalesce(sum(case when billing_settled then coalesce(billed_usd, 0) else max_usd end), 0)`.as("c"))
    .where("adapter", "=", VERIFY_ADAPTER)
    .where("created_at", ">=", sql<Date>`date_trunc('month', now())`)
    .executeTakeFirstOrThrow();
  return Number(r.c);
}

/** Contacts with an email on Top accounts (including recently contacted ones) not checked in FRESH_DAYS, best accounts first. */
export async function verifyQueue(db: DB, limit = 5000) {
  const top = db.selectFrom("accounts").select("id").where(where(topFilters({ includeContacted: true })));
  return db
    .selectFrom("contacts as c")
    .innerJoin("accounts as a", "a.id", "c.account_id")
    .select(["c.id", "c.account_id", "c.work_email"])
    .where("c.work_email", "is not", null)
    .where("c.account_id", "in", top as never)
    .where((eb) => eb.or([eb("c.email_verified_at", "is", null), eb("c.email_verified_at", "<", sql<Date>`now() - make_interval(days => ${FRESH_DAYS})`)]))
    .orderBy(sql`a.why_now_score desc nulls last`)
    .orderBy("c.id")
    .limit(limit)
    .execute();
}

export async function verifyTopEmails(db: DB, graphed: Graphed, opts: { max?: number; concurrency?: number; dryRun?: boolean; log?: (m: string) => void } = {}) {
  const log = opts.log ?? (() => {});
  // One check per (account, address): the same person can sit in contacts twice, and two workers asking for the same
  // lookup at once made the second one "blocked" (2026-11-16 first run stopped after 12).
  const rows = await verifyQueue(db, opts.max ?? 5000);
  const byKey = new Map<string, { account_id: string; email: string; ids: string[] }>();
  for (const r of rows) {
    const email = r.work_email!.trim().toLowerCase();
    const k = `${r.account_id}|${email}`;
    const e = byKey.get(k);
    if (e) e.ids.push(String(r.id)); else byKey.set(k, { account_id: String(r.account_id), email, ids: [String(r.id)] });
  }
  const queue = [...byKey.values()];
  const left = Math.round((VERIFY_MONTHLY_CAP_USD - (await spentThisMonth(db))) * 10000) / 10000;
  const report = { queued: queue.length, contacts: rows.length, checked: 0, cached: 0, failed: 0, blocked: 0, billedUsd: 0, leftUsd: left, byStatus: {} as Record<string, number> };
  if (opts.dryRun || !queue.length) {
    log(`email verify: ${queue.length} to check, ~$${(queue.length * VERIFY_USD).toFixed(2)}, $${left} left this month${opts.dryRun ? " (dry run)" : ""}`);
    return report;
  }
  if (left < VERIFY_MAX_USD) { log(`email verify: monthly cap $${VERIFY_MONTHLY_CAP_USD} reached`); return report; }
  if (!graphed.isConfigured()) throw new Error("Graphed tools not configured (run under graphed exec)");
  const job = await db
    .insertInto("enrichment_jobs")
    .values({ stage: "email_verify", account_ids: [], groups: [], plan: JSON.stringify({ perAccount: [], byAdapter: {}, excluded: [] }), est_usd: Math.min(left, queue.length * VERIFY_USD), max_usd: left, created_by: "email-verify" })
    .returning("id")
    .executeTakeFirstOrThrow();
  await approveJob(db, job.id, { capUsd: left, by: "email-verify", approvalText: `${VERIFY_APPROVAL} Remaining this month: $${left}.` });

  let next = 0;
  let stop = false;
  const worker = async () => {
    while (!stop && next < queue.length) {
      const c = queue[next++];
      const r = await runAdhoc(db, graphed.tools, job.id, { accountId: c.account_id, adapter: VERIFY_ADAPTER, toolId: VERIFY_TOOL, input: { email: c.email }, estUsd: VERIFY_USD, maxUsd: VERIFY_MAX_USD, freshnessDays: FRESH_DAYS }, 120);
      if (r.status === "blocked" || r.status === "failed") {
        // Only a budget block (kill switch, job cap, daily/monthly limit) stops the run; anything else is one address.
        if (r.status === "blocked" && !/already running/.test(r.reason)) { report.blocked++; stop = true; log(`email verify: stopped (${r.reason})`); break; }
        report.failed++;
        continue;
      }
      const ok = r as Extract<typeof r, { status: "fresh" | "cached" }>;
      if (ok.status === "cached") report.cached++; else report.checked++;
      report.billedUsd += ok.billedUsd ?? 0;
      const status = mapResult(ok.result as { result?: string });
      if (status) {
        await db.updateTable("contacts").set({ email_status: status, email_verified_at: new Date(), updated_at: new Date() }).where("id", "in", c.ids).execute();
        report.byStatus[status] = (report.byStatus[status] ?? 0) + 1;
      }
      await markParsed(db, ok.runId, { answered: status ? ["email_status"] : [], observations: 0, notes: status ? [] : ["unrecognised verifier result"] });
      if ((report.checked + report.cached) % 200 === 0) log(`email verify: ${report.checked + report.cached}/${queue.length}`);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(opts.concurrency ?? 8, 16)) }, worker));
  await db.updateTable("enrichment_jobs").set({ status: "done", finished_at: new Date(), report: JSON.stringify(report) }).where("id", "=", job.id).execute();
  report.billedUsd = Math.round(report.billedUsd * 10000) / 10000;
  const value = JSON.stringify({ at: new Date().toISOString(), ...report });
  await db.insertInto("app_settings").values({ key: "email_verify_last_run", value }).onConflict((oc) => oc.column("key").doUpdateSet({ value, updated_at: new Date() })).execute();
  log(`email verify: ${JSON.stringify(report)}`);
  return report;
}
