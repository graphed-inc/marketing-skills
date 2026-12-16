import "./setup";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { sql } from "kysely";
import { pruneApply, pruneDryRun } from "../src/tam/prune-jobs";
import { applySubdomains, planSubdomains, undoSubdomains } from "../src/tam/subdomains-run";
import { freshDb } from "./helpers";

let h: Awaited<ReturnType<typeof freshDb>>;
before(async () => { h = await freshDb("cleanup"); });
after(async () => { await h.drop(); });

const acct = async (domain: string, extra: Record<string, unknown> = {}) =>
  (await h.db.insertInto("accounts").values({ domain, tam_segment: "ecommerce", ...extra } as never).returning("id").executeTakeFirstOrThrow()).id;

describe("subdomain apply / undo", () => {
  it("aliases brand subdomains, flags hosted, and undoes everything", async () => {
    const brand = await acct("brand.com");
    const shop = await acct("shop.brand.com");
    const ca = await acct("ca.brand.com");
    const other = await acct("nowhere-parent.example.com"); // parent not in TAM -> standalone
    const tenant = await acct("tenant.myshopify.com");
    const plan = await planSubdomains(h.db);
    assert.equal(plan.counts.brand_alias, 2);
    assert.equal(plan.counts.hosted, 1);
    assert.equal(plan.counts.standalone, 1);
    const dry = await h.db.selectFrom("accounts").select("tam_status").where("id", "=", shop).executeTakeFirstOrThrow();
    assert.equal(dry.tam_status, "active"); // planning wrote nothing

    const r = await applySubdomains(h.db, plan, { batch: 1 });
    assert.deepEqual([r.aliased, r.hostedSet], [2, 1]);
    const rows = await h.db.selectFrom("accounts").select(["id", "tam_status", "alias_of", "hosted_store", "aliases"]).execute();
    const by = (id: string) => rows.find((x) => x.id === id)!;
    assert.equal(by(shop).tam_status, "alias");
    assert.equal(by(shop).alias_of, brand);
    assert.deepEqual(by(brand).aliases, ["ca.brand.com", "shop.brand.com"]);
    assert.equal(by(tenant).hosted_store, true);
    assert.equal(by(tenant).tam_status, "active");
    assert.equal(by(other).tam_status, "active");
    assert.equal((await planSubdomains(h.db)).counts.brand_alias, 0); // re-plan: already applied

    const u = await undoSubdomains(h.db);
    assert.deepEqual([u.unaliased, u.hostedCleared], [2, 1]);
    const after = await h.db.selectFrom("accounts").select(["id", "tam_status", "alias_of", "hosted_store", "aliases"]).execute();
    assert.ok(after.every((x) => x.tam_status === "active" && x.alias_of === null && !x.hosted_store && x.aliases.length === 0));
    assert.ok(ca);
  });
});

describe("prune jobs", () => {
  it("deletes only jobs that provably bought nothing", async () => {
    const a = await acct("p1.com");
    const mkJob = async (o: { status?: string; by?: string; stage?: string; freshCalls?: number }) =>
      (await h.db.insertInto("enrichment_jobs").values({
        status: o.status ?? "done", stage: o.stage ?? "batch", account_ids: [a] as never, groups: ["social"] as never, plan: "{}", est_usd: 0, max_usd: 0, created_by: o.by ?? "instagram-new-stores",
        report: JSON.stringify({ items: { freshCalls: o.freshCalls ?? 0 }, usd: { actualSettled: 0 } }) as never,
      }).returning("id").executeTakeFirstOrThrow()).id;
    const approve = async (jobId: string) => {
      const ap = await h.db.insertInto("spend_approvals").values({ stage: "batch", scope: "{}", est_usd: 0, cap_usd: 1, approved_by: "t", approval_text: "t" }).returning("id").executeTakeFirstOrThrow();
      await h.db.updateTable("enrichment_jobs").set({ approval_id: ap.id }).where("id", "=", jobId).execute();
    };
    const run = async (workKey: string, firstJob: string | null, status = "failed", billed: string | null = "0") =>
      (await sql<{ id: string }>`insert into provider_runs (work_key, account_id, adapter, tool_id, input, input_version, idempotency_key, status, first_job_id, est_usd, max_usd, billed_usd, billing_settled)
        values (${workKey}, ${a}, 'instagram_profile', 't', '{}', 1, ${workKey}, ${status}, ${firstJob}, 0, 0, ${billed}, true) returning id`.execute(h.db)).rows[0].id;
    const item = (jobId: string, runId: string | null, outcome: string | null) =>
      h.db.insertInto("enrichment_job_items").values({ job_id: jobId, account_id: a, groups: ["social"] as never, decision: "fetch", provider_run_id: runId, outcome } as never).execute();

    const owner = await mkJob({}); // owns a failed run -> kept
    const failedRun = await run("k1", owner);
    await item(owner, failedRun, "failed");
    const loop1 = await mkJob({}); await approve(loop1); await item(loop1, failedRun, "failed"); await item(loop1, null, null); // prunable
    const loop2 = await mkJob({}); await approve(loop2); await item(loop2, failedRun, "failed"); // prunable
    const retried = await run("k4", owner, "parsed", "0.0022"); // the owner retried later and paid
    const loop3 = await mkJob({}); await item(loop3, retried, "failed"); // only pointed at it -> prunable
    const bought = await mkJob({}); const paid = await run("k2", null, "parsed", "0.0022"); await item(bought, paid, "cached"); // cached item -> kept
    const billedFail = await mkJob({}); const bf = await run("k3", null, "failed", "0.5"); await item(billedFail, bf, "failed"); // failed but billed -> kept
    const running = await mkJob({ status: "running" }); await item(running, null, "failed");
    const paused = await mkJob({ status: "paused" });
    const acctReq = await mkJob({ stage: "account_request" });
    const calls = await mkJob({ freshCalls: 3 });
    const young = await mkJob({ by: "instagram-young" }); await item(young, failedRun, "failed"); // other creator
    const pendingItem = await mkJob({}); await item(pendingItem, null, "pending");
    const reqJob = await mkJob({}); await h.db.insertInto("refresh_requests").values({ account_ids: [a] as never, fields: [] as never, requested_by: "t", job_id: reqJob } as never).execute();

    const expectPrunable = [loop1, loop2, loop3, young];
    const rep = await pruneDryRun(h.db, { step: 3 });
    assert.equal(rep.prunable.jobs, expectPrunable.length);
    assert.equal(rep.byCreator["instagram-new-stores"].jobs, 3);
    assert.equal(rep.prunable.items, 5);
    assert.equal(rep.prunable.approvals, 2);
    assert.equal(rep.exact, true);

    await h.db.insertInto("app_settings").values({ key: "instagram_backfill_new", value: JSON.stringify({ followerJobs: [loop1, loop2, owner] }) as never }).execute();
    const res = await pruneApply(h.db, { createdBy: ["instagram-new-stores"], batch: 1 });
    assert.deepEqual([res.jobs, res.items, res.approvals], [3, 4, 2]);
    assert.equal(res.followerJobsTrimmed, 2);
    const left = (await h.db.selectFrom("enrichment_jobs").select("id").execute()).map((r) => r.id);
    for (const keep of [owner, bought, billedFail, running, paused, acctReq, calls, young, pendingItem, reqJob]) assert.ok(left.includes(keep), `kept ${keep}`);
    assert.ok(!left.includes(loop1) && !left.includes(loop2) && !left.includes(loop3));
    const st = (await h.db.selectFrom("app_settings").select("value").where("key", "=", "instagram_backfill_new").executeTakeFirstOrThrow()).value as { followerJobs: string[] };
    assert.deepEqual(st.followerJobs, [owner]);
    const again = await pruneApply(h.db, { createdBy: ["instagram-new-stores"] }); // resumable / idempotent
    assert.equal(again.jobs, 0);
  });
});
