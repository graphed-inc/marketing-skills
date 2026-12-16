import "./setup";
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { sql } from "kysely";
import type { ToolsClient } from "../src/tam/enrichment";
import { approveJob, jobReport, paidSpendBlock, paidSpendRoom, planEnrichment, releaseModelSpend, reserveModelSpend, resumeJob, runJob, settleBilling } from "../src/tam/enrichment";
import { importFile } from "../src/tam/importer";
import { buildExport } from "../src/tam/export";
import { missingSummary, parseFilters, searchAccounts } from "../src/tam/query";
import { baseRows, toCsv } from "./fixtures";
import { count, freshDb, tmpFile } from "./helpers";

// Fake Graphed Tools: records every start (= every billable call). Results are SYNTHETIC.
class FakeTools implements ToolsClient {
  starts: { tool: string; key?: string }[] = [];
  byKey = new Map<string, string>();
  timeoutsLeft = 0;
  billingPending = false;
  private n = 0;
  async start(tool: string, input?: object, o?: { idempotencyKey?: string }) {
    await new Promise((r) => setTimeout(r, 5));
    if (o?.idempotencyKey && this.byKey.has(o.idempotencyKey)) return { id: this.byKey.get(o.idempotencyKey)! }; // replay
    this.starts.push({ tool, key: o?.idempotencyKey });
    const id = `trn_fake_${++this.n}`;
    if (o?.idempotencyKey) this.byKey.set(o.idempotencyKey, id);
    this.inputs.set(id, { tool, input });
    return { id };
  }
  inputs = new Map<string, { tool: string; input?: object }>();
  async get(id: string) {
    return { id, status: "ready", billedMicros: this.billingPending ? null : this.price(id) };
  }
  async wait(id: string) {
    if (this.timeoutsLeft > 0) {
      this.timeoutsLeft--;
      const e = new Error("wait timed out");
      e.name = "GraphedTimeoutError";
      throw e;
    }
    return this.get(id);
  }
  price(id: string) {
    const tool = this.inputs.get(id)!.tool;
    return tool.startsWith("apify:apivault") ? 10350 : tool.startsWith("dataforseo") ? 13800 : tool.startsWith("apollo") ? 9200 : 1150;
  }
  async downloadResult<T>(id: string): Promise<T> {
    const { tool, input } = this.inputs.get(id)!;
    if (tool.startsWith("apify:apivault")) {
      return [{ domain: (input as { storeUrls: string[] }).storeUrls[0], estimated_founded_year: 2021, estimated_brand_age_years: 5, revenue_estimate: { annualized_revenue: 4_200_000 }, international_expansion_score: 40, markets: ["US", "CA"], tech_stack: ["Klaviyo", "RivalCo Events", "Gorgias"] }] as T;
    }
    if (tool.startsWith("dataforseo")) return { tasks: [{ result: [{ technologies: { marketing: { analytics: ["OtherCo"] }, analytics: ["Google Analytics"] } }] }] } as T;
    if (tool.startsWith("apollo")) return { organization: { estimated_num_employees: 42, linkedin_url: "https://linkedin.com/company/x", founded_year: 2019 } } as T;
    return { organic: [] } as T;
  }
}

describe("enrichment + team reads", () => {
  let ctx: Awaited<ReturnType<typeof freshDb>>;
  let tools: FakeTools;
  let ids: string[];
  before(async () => {
    ctx = await freshDb("enrich");
    const rows = baseRows(60).map((r) => ({ ...r, "Store Created Date": "", "Annual Revenue": "", "Revenue Range": "" })); // gaps to fill
    await importFile(ctx.db, { filePath: tmpFile("t.csv", toCsv(rows)), asOf: "2026-10-28" });
    ids = (await ctx.db.selectFrom("accounts").select("id").where("platform", "=", "Shopify").orderBy("id").limit(12).execute()).map((r) => r.id);
  });
  after(async () => { await ctx.drop(); });
  beforeEach(() => { tools = new FakeTools(); });

  const enable = async (daily = 5, monthly = 50) => {
    await ctx.db.updateTable("app_settings").set({ value: "true" }).where("key", "=", "paid_enrichment_enabled").execute();
    await ctx.db.updateTable("spend_limits").set({ cap_usd: daily }).where("scope", "=", "daily").execute();
    await ctx.db.updateTable("spend_limits").set({ cap_usd: monthly }).where("scope", "=", "monthly").execute();
  };

  it("model calls outside a job obey the paid switch and spend limits (fresh install spends nothing)", async () => {
    const before = await ctx.db.selectFrom("spend_limits").select(["scope", "cap_usd"]).execute();
    assert.match((await paidSpendBlock(ctx.db, 0.02)) ?? "", /paid enrichment is disabled/);
    assert.equal((await paidSpendRoom(ctx.db)).usd, 0);
    await enable(1, 10);
    assert.equal(await paidSpendBlock(ctx.db, 0.02), null);
    // A $1 daily limit leaves $1 of room: a $2 run is cut to $1, not refused.
    assert.deepEqual(await paidSpendRoom(ctx.db), { blocked: null, usd: 1 });
    assert.match((await paidSpendBlock(ctx.db, 2)) ?? "", /only \$1 left/);
    // Call-intel note reads count against the same limits.
    await ctx.db.insertInto("call_extractions").values({ source: "note", source_id: "spend-test", text_hash: "x", occurred_at: new Date(), status: "done", usd: "0.4", extracted_at: new Date() } as never).execute();
    assert.deepEqual(await paidSpendRoom(ctx.db), { blocked: null, usd: 0.6 });
    await ctx.db.deleteFrom("call_extractions").where("source_id", "=", "spend-test").execute();
    // Holds: money is held before a model call starts, so two runs at once cannot spend the same dollar.
    const h1 = await reserveModelSpend(ctx.db, "call_intel", 0.7, 0.001);
    assert.ok("id" in h1 && h1.usd === 0.7);
    const h2 = await reserveModelSpend(ctx.db, "call_intel", 2, 0.001);
    assert.ok("id" in h2 && Math.abs(h2.usd - 0.3) < 1e-9); // only what is left
    assert.ok("blocked" in (await reserveModelSpend(ctx.db, "request_planner", 0.02, 0.02)));
    if ("id" in h1) await releaseModelSpend(ctx.db, h1.id);
    if ("id" in h2) await releaseModelSpend(ctx.db, h2.id);
    assert.deepEqual(await paidSpendRoom(ctx.db), { blocked: null, usd: 1 });
    await ctx.db.updateTable("spend_limits").set({ cap_usd: 0 }).where("scope", "=", "daily").execute();
    assert.match((await paidSpendBlock(ctx.db, 0.02)) ?? "", /daily limit/);
    // put the fresh-install state back for the tests below
    await ctx.db.updateTable("app_settings").set({ value: "false" }).where("key", "=", "paid_enrichment_enabled").execute();
    for (const l of before) await ctx.db.updateTable("spend_limits").set({ cap_usd: l.cap_usd }).where("scope", "=", l.scope).execute();
  });

  it("team queries and exports make zero provider calls and show gaps instead of filling them", async () => {
    const f = parseFilters(new URLSearchParams("segment=ecommerce&revenue_min=2000000&revenue_max=20000000&store_age_max_years=5&competitor=rivalco,otherco"));
    assert.ok(f.ok);
    const res = await searchAccounts(ctx.db, f.ok ? f.filters : {});
    assert.equal(res.total, 0); // revenue/age/tech unknown → nothing matches, nothing invented
    const gaps = await missingSummary(ctx.db, { segment: "ecommerce" });
    assert.equal(gaps.revenue, gaps.total);
    assert.equal(gaps.competitor_tech_unchecked, gaps.total);
    await buildExport(ctx.db, { segment: "ecommerce" }, { writer: (fn) => ctx.db.transaction().execute(fn), requestedBy: "test" });
    assert.equal(tools.starts.length, 0);
  });

  it("filters reject unknown keys and junk", () => {
    assert.equal(parseFilters(new URLSearchParams("segment=ecommerce;drop table accounts")).ok, false);
    assert.equal(parseFilters(new URLSearchParams("sql=select 1")).ok, false);
    assert.equal(parseFilters(new URLSearchParams("missing=api_keys")).ok, false);
    assert.equal(parseFilters(new URLSearchParams("revenue_min=abc")).ok, false);
  });

  it("paid enrichment is off by default: an approved job dispatches nothing", async () => {
    const plan = await planEnrichment(ctx.db, { accountIds: ids.slice(0, 1), groups: ["brand_age", "revenue"], createdBy: "test", stage: "trial_1" });
    assert.equal(plan.fetchCalls, 1);
    assert.ok(plan.estUsd > 0);
    await approveJob(ctx.db, plan.jobId, { capUsd: 0.05, by: "approver", approvalText: "yes, run 1 account" });
    const r = await runJob(ctx.db, tools, plan.jobId);
    assert.equal(tools.starts.length, 0);
    assert.match(r.stopReason ?? "", /disabled/);
  });

  it("trial run: estimate vs actual, observations written, re-plan reuses (no new calls)", async () => {
    await enable();
    const plan = await planEnrichment(ctx.db, { accountIds: ids.slice(1, 2), groups: ["brand_age", "revenue", "competitor_tech"], createdBy: "test", stage: "trial_1" });
    assert.equal(plan.fetchCalls, 1); // one Shopify analyzer call answers all three groups
    assert.equal(plan.byAdapter.shopify_analyzer.calls, 1);
    await assert.rejects(runJob(ctx.db, tools, plan.jobId), /must be approved/);
    await approveJob(ctx.db, plan.jobId, { capUsd: 0.05, by: "approver", approvalText: "approved: 1 account, cap $0.05" });
    const r = await runJob(ctx.db, tools, plan.jobId);
    assert.equal(tools.starts.length, 1);
    assert.equal(r.accounts.attempted, 1);
    assert.equal(r.accounts.enriched, 1);
    assert.equal(r.usd.actualSettled, 0.0104); // 10350 micros = 1.035 credits
    assert.equal(r.usd.estimated, 0.0104);
    assert.equal(r.billingFinal, true);
    const a = await ctx.db.selectFrom("accounts").selectAll().where("id", "=", ids[1]).executeTakeFirstOrThrow();
    assert.equal(a.founded_year_est, 2021);
    assert.equal(Number(a.revenue_annual_usd), 4_200_000);
    assert.equal(a.competitor_tech.rivalco, "likely");
    assert.equal(a.competitor_tech.otherco, undefined); // not detected ≠ "not used": stays unknown
    assert.equal(a.provenance.revenue_annual_usd.kind, "provider");
    // evidence is readable by a second reader through the normal query path
    const seen = await searchAccounts(ctx.db, { competitor: ["rivalco"] });
    assert.ok(seen.rows.some((x) => x.id === ids[1]));
    // same request again → covered, zero calls
    const again = await planEnrichment(ctx.db, { accountIds: ids.slice(1, 2), groups: ["brand_age", "revenue", "competitor_tech"], createdBy: "test" });
    assert.equal(again.fetchCalls, 0);
    assert.equal(again.estUsd, 0);
  });

  it("concurrent jobs for the same accounts share runs instead of buying twice", async () => {
    await enable();
    const acct = ids.slice(2, 6);
    const p1 = await planEnrichment(ctx.db, { accountIds: acct, groups: ["revenue"], createdBy: "a" });
    const p2 = await planEnrichment(ctx.db, { accountIds: acct, groups: ["revenue"], createdBy: "b" });
    assert.equal(p1.fetchCalls, 4);
    assert.equal(p2.fetchCalls, 4); // both planned before either ran
    await approveJob(ctx.db, p1.jobId, { capUsd: 1, by: "approver", approvalText: "ok" });
    await approveJob(ctx.db, p2.jobId, { capUsd: 1, by: "approver", approvalText: "ok" });
    await Promise.all([runJob(ctx.db, tools, p1.jobId, { concurrency: 3 }), runJob(ctx.db, tools, p2.jobId, { concurrency: 3 })]);
    assert.equal(tools.starts.length, 4);
    assert.equal(await count(ctx.db, "provider_runs", `account_id in (${acct.join(",")})`), 4);
  });

  it("a timeout leaves the run pending; resume polls the same trn_ id and never re-bills", async () => {
    await enable();
    tools.timeoutsLeft = 1;
    const p = await planEnrichment(ctx.db, { accountIds: ids.slice(6, 7), groups: ["revenue"], createdBy: "test" });
    await approveJob(ctx.db, p.jobId, { capUsd: 0.05, by: "approver", approvalText: "ok" });
    const first = await runJob(ctx.db, tools, p.jobId);
    assert.equal(first.items.pending, 1);
    const job = await ctx.db.selectFrom("enrichment_jobs").select("status").where("id", "=", p.jobId).executeTakeFirstOrThrow();
    assert.equal(job.status, "paused");
    const run = await ctx.db.selectFrom("provider_runs").selectAll().where("account_id", "=", ids[6]).executeTakeFirstOrThrow();
    assert.match(run.run_id ?? "", /^trn_fake_/); // persisted before waiting
    const second = await resumeJob(ctx.db, tools, p.jobId);
    assert.equal(tools.starts.length, 1);
    assert.equal(second.items.pending, 0);
    assert.equal(second.accounts.enriched, 1);
    const run2 = await ctx.db.selectFrom("provider_runs").selectAll().where("account_id", "=", ids[6]).executeTakeFirstOrThrow();
    assert.equal(run2.run_id, run.run_id);
  });

  it("a crash between reserve and start replays via the idempotency key", async () => {
    await enable();
    const p = await planEnrichment(ctx.db, { accountIds: ids.slice(7, 8), groups: ["revenue"], createdBy: "test" });
    await approveJob(ctx.db, p.jobId, { capUsd: 0.05, by: "approver", approvalText: "ok" });
    // simulate: the provider accepted the start but we crashed before saving trn_ id
    const r = await runJob(ctx.db, tools, p.jobId);
    assert.equal(tools.starts.length, 1);
    const run = await ctx.db.selectFrom("provider_runs").selectAll().where("account_id", "=", ids[7]).executeTakeFirstOrThrow();
    await ctx.db.updateTable("provider_runs").set({ status: "reserved", run_id: null }).where("id", "=", run.id).execute();
    await ctx.db.updateTable("enrichment_job_items").set({ outcome: "pending" }).where("job_id", "=", p.jobId).execute();
    await ctx.db.updateTable("enrichment_jobs").set({ status: "running" }).where("id", "=", p.jobId).execute(); // what a crash leaves
    await resumeJob(ctx.db, tools, p.jobId);
    assert.equal(tools.starts.length, 1); // replayed, not re-started
    void r;
  });

  it("caps stop dispatch before they can be exceeded; pending billing holds its reservation", async () => {
    await enable();
    tools.billingPending = true;
    const p = await planEnrichment(ctx.db, { accountIds: ids.slice(8, 12), groups: ["revenue"], createdBy: "test", stage: "trial_10" });
    assert.equal(p.fetchCalls, 4);
    // cap allows exactly one worst-case call (0.0207) but not two
    await approveJob(ctx.db, p.jobId, { capUsd: 0.03, by: "approver", approvalText: "cap 3 cents" });
    const r = await runJob(ctx.db, tools, p.jobId, { concurrency: 1 });
    assert.equal(tools.starts.length, 1);
    assert.match(r.stopReason ?? "", /job cap/);
    assert.equal(r.accounts.skippedBudget, 3);
    assert.equal(r.billingFinal, false);
    assert.equal(r.usd.pendingBillingWorstCase, 0.0207);
    assert.ok(r.usd.remainingInCap! >= 0);
    tools.billingPending = false;
    assert.equal(await settleBilling(ctx.db, tools), 1);
    const settled = await jobReport(ctx.db, p.jobId);
    assert.equal(settled.billingFinal, true);
    assert.equal(settled.usd.actualSettled, 0.0104);
  });

  it("daily limit stops all jobs", async () => {
    await enable(0.001, 50);
    const p = await planEnrichment(ctx.db, { accountIds: [ids[0]], groups: ["competitor_tech"], createdBy: "test" });
    await approveJob(ctx.db, p.jobId, { capUsd: 1, by: "approver", approvalText: "ok" });
    const r = await runJob(ctx.db, tools, p.jobId);
    assert.equal(tools.starts.length, 0);
    assert.match(r.stopReason ?? "", /daily limit/);
  });
});

describe("database-enforced team access", () => {
  let ctx: Awaited<ReturnType<typeof freshDb>>;
  before(async () => {
    ctx = await freshDb("access");
    await importFile(ctx.db, { filePath: tmpFile("t.csv", toCsv(baseRows(5))), asOf: "2026-10-28" });
  });
  after(async () => { await ctx.drop(); });

  it("tam_team can read and file requests, but cannot change account data or read keys", async () => {
    const { Kysely, PostgresDialect } = await import("kysely");
    const { Pool } = await import("pg");
    const role = `tam_team_test_${process.pid}`;
    await sql`drop role if exists ${sql.id(role)}`.execute(ctx.db);
    await sql`create role ${sql.id(role)} login password 'team-test-password-123'`.execute(ctx.db);
    await sql`grant select on all tables in schema public to ${sql.id(role)}`.execute(ctx.db);
    await sql`revoke select on api_keys from ${sql.id(role)}`.execute(ctx.db);
    for (const t of ["segments", "segment_versions", "exports", "refresh_requests"]) await sql`grant insert on ${sql.id(t)} to ${sql.id(role)}`.execute(ctx.db);
    await sql`grant usage, select on all sequences in schema public to ${sql.id(role)}`.execute(ctx.db);
    const u = new URL(ctx.url);
    u.username = role;
    u.password = "team-test-password-123";
    const team = new Kysely<never>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: u.toString(), options: "-c default_transaction_read_only=on" }) }) });
    try {
      const n = await sql<{ n: number }>`select count(*)::int n from accounts`.execute(team);
      assert.equal(n.rows[0].n, 10); // 5 base rows + 5 edge-case accounts
      await assert.rejects(sql`update accounts set name = 'x'`.execute(team), /read-only transaction/);
      await assert.rejects(team.transaction().execute(async (t) => { await sql`set transaction read write`.execute(t); await sql`update accounts set name = 'x'`.execute(t); }), /permission denied/);
      await assert.rejects(team.transaction().execute(async (t) => { await sql`set transaction read write`.execute(t); await sql`insert into observations (account_id, field_key, value, source_kind, source_name, precedence, observed_at, date_basis) values (1,'name','"x"','manual','x',100,now(),'observed')`.execute(t); }), /permission denied/);
      await assert.rejects(team.transaction().execute(async (t) => { await sql`set transaction read write`.execute(t); await sql`insert into enrichment_jobs (account_ids, groups, plan, est_usd, max_usd, created_by) values ('{1}','{revenue}','{}',0,0,'x')`.execute(t); }), /permission denied/);
      await assert.rejects(sql`select * from api_keys`.execute(team), /permission denied/);
      await team.transaction().execute(async (t) => { await sql`set transaction read write`.execute(t); await sql`insert into refresh_requests (account_ids, fields, requested_by) values ('{1}', '{revenue_annual_usd}', 'ae@example.com')`.execute(t); });
    } finally {
      await team.destroy();
      await sql`drop owned by ${sql.id(role)}`.execute(ctx.db);
      await sql`drop role if exists ${sql.id(role)}`.execute(ctx.db);
    }
  });
});
