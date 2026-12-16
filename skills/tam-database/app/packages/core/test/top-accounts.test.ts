import "./setup";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { Kysely } from "kysely";
import type { Database } from "../src/db/types";
import { bestContacts, refreshWhyNow, topFilters, topReasonCounts } from "../src/tam/priority";
import { mapResult } from "../src/tam/email-verify";
import { parseFilters, searchAccounts } from "../src/tam/query";
import { freshDb } from "./helpers";

// /top (2026-11-16): unclaimed accounts with TOP_MIN_INTENT intent points, ranked by the stored why-now score.
describe("top accounts: stored why-now score and the /top definition", () => {
  let db: Kysely<Database>;
  let drop: () => Promise<void>;
  const daysAgo = (d: number) => new Date(Date.now() - d * 86400000);

  before(async () => {
    ({ db, drop } = await freshDb("top"));
    await db.insertInto("crm_owners").values([
      { owner_id: "1", name: "Ava AE", email: "ava@x.com", is_ae: true, active: true },
      { owner_id: "2", name: "Bulk Owner", email: "bulk@x.com", is_ae: false, active: true },
    ] as never).execute();
    await db.insertInto("accounts").values([
      { domain: "hire.com", tam_segment: "saas", revenue_annual_usd: "20000000", money_hire_start: daysAgo(20), money_hire_title: "Head of Growth" }, // 3: qualifies
      { domain: "renewal-hire.com", tam_segment: "saas", revenue_annual_usd: "30000000", money_hire_start: daysAgo(10), money_hire_title: "CMO", latest_funding_date: daysAgo(30) }, // 3+2: ranks first
      { domain: "aeowned.com", tam_segment: "saas", revenue_annual_usd: "8000000", money_hire_start: daysAgo(20), money_hire_title: "Head of Growth", crm_owner_id: "1" }, // claimed by an AE
      { domain: "bulk.com", tam_segment: "saas", revenue_annual_usd: "5000000", money_hire_start: daysAgo(20), money_hire_title: "Head of Growth", crm_owner_id: "2" }, // non-AE owner: unclaimed
      { domain: "touched.com", tam_segment: "saas", revenue_annual_usd: "5000000", money_hire_start: daysAgo(20), money_hire_title: "Head of Growth", crm_last_contacted: daysAgo(3) }, // contacted 3 days ago
      { domain: "customer.com", tam_segment: "saas", revenue_annual_usd: "8000000", money_hire_start: daysAgo(20), money_hire_title: "Head of Growth", crm_lifecycle: "customer" },
      { domain: "giant.com", tam_segment: "ecommerce", revenue_annual_usd: "100000000", employee_range: "10,001+", money_hire_start: daysAgo(20), money_hire_title: "Head of Growth" }, // enterprise
      { domain: "newstore.com", tam_segment: "ecommerce", revenue_annual_usd: "3000000", tam_source: "Store Leads new store", store_breakout: ["$3M in year one"], store_created_date: daysAgo(100) }, // new_store + breakout only: background
      { domain: "quiet.com", tam_segment: "ecommerce", revenue_annual_usd: "9000000", has_currency_selector: true, store_created_date: daysAgo(400) }, // background only
    ] as never).execute();
  });
  after(async () => drop());

  const domains = async (f = topFilters()) => (await searchAccounts(db, f, 1, 50)).rows.map((r) => r.domain);

  it("stores score, intent points and reason keys, and only rewrites rows that changed", async () => {
    const first = await refreshWhyNow(db);
    assert.ok(first.changed >= 9);
    const r = await db.selectFrom("accounts").select(["why_now_score", "why_now_intent", "why_now_keys"]).where("domain", "=", "newstore.com").executeTakeFirstOrThrow();
    assert.deepEqual([...r.why_now_keys!].sort(), ["breakout", "new_store", "young_store"]);
    assert.equal(r.why_now_score, 4); // 2 + 1 + 1
    assert.equal(r.why_now_intent, 2); // new_store and young_store are background
    assert.equal((await refreshWhyNow(db)).changed, 0);
  });

  it("lists unclaimed accounts with a real reason, strongest first", async () => {
    assert.deepEqual(await domains(), ["renewal-hire.com", "hire.com", "bulk.com"]);
  });

  it("can include recently contacted accounts and filter by reason and segment", async () => {
    assert.ok((await domains(topFilters({ includeContacted: true }))).includes("touched.com"));
    assert.deepEqual(await domains(topFilters({ reason: ["raised"] })), ["renewal-hire.com"]);
    assert.deepEqual(await domains(topFilters({ segment: "ecommerce" })), []);
    const counts = await topReasonCounts(db, topFilters());
    assert.equal(counts.money_hire, 3);
    assert.equal(counts.raised, 1);
  });

  it("the filters round-trip through the URL (export, API, Open in Accounts)", () => {
    const p = parseFilters({ intent_min: "3", reason: "money_hire,raised", employees_max: "10000", owner: "not_ae" });
    assert.ok(p.ok);
    assert.ok(!parseFilters({ reason: "not_a_reason" }).ok);
  });

  it("picks the person to reach first: new hire, then title, then a verified email", async () => {
    const id = (await db.selectFrom("accounts").select("id").where("domain", "=", "renewal-hire.com").executeTakeFirstOrThrow()).id;
    await db.insertInto("contacts").values([
      { account_id: id, full_name: "Old Coordinator", title: "Marketing Coordinator", role_bucket: "other", work_email: "a@x.com", email_status: "valid", source: "getleads" },
      { account_id: id, full_name: "Growth Head", title: "Head of Growth", role_bucket: "buyer", work_email: "b@x.com", email_status: "invalid", source: "getleads" },
      { account_id: id, full_name: "Growth Two", title: "VP Marketing", role_bucket: "buyer", work_email: "c@x.com", email_status: "catch_all", source: "getleads" },
    ] as never).execute();
    let best = (await bestContacts(db, [id])).get(String(id))!;
    assert.equal(best.full_name, "Growth Two"); // a buyer title beats anyone else; catch-all beats a bouncing address
    assert.equal(best.more, 2);
    await db.insertInto("contacts").values({ account_id: id, full_name: "New CMO", title: "CMO", role_bucket: "buyer", employment_start: daysAgo(15), source: "getleads" } as never).execute();
    best = (await bestContacts(db, [id])).get(String(id))!;
    assert.equal(best.full_name, "New CMO");
    assert.equal((await bestContacts(db, [])).size, 0);
  });

  it("maps verifier results onto contact email status", () => {
    assert.equal(mapResult({ result: "ok" }), "valid");
    assert.equal(mapResult({ result: "catch_all" }), "catch_all");
    assert.equal(mapResult({ result: "invalid" }), "invalid");
    assert.equal(mapResult({ result: "weird" }), null);
    assert.equal(mapResult(null), null);
  });

  it("accounts that leave the TAM lose their score", async () => {
    await db.updateTable("accounts").set({ tam_status: "rejected" }).where("domain", "=", "hire.com").execute();
    assert.equal((await refreshWhyNow(db)).cleared, 1);
    assert.deepEqual(await domains(), ["renewal-hire.com", "bulk.com"]);
  });
});
