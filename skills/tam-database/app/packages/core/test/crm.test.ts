import "./setup";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { Kysely } from "kysely";
import type { Graphed } from "@graphed-inc/sdk";
import type { Database } from "../src/db/types";
import { companyDomains, stageFromHubspot, stricterStage, syncCrmLifecycle } from "../src/tam/crm-lifecycle";
import { ownerOptions, parseFilters, searchAccounts } from "../src/tam/query";
import { freshDb } from "./helpers";
import { setHubspotConfigForTest, setHubspotFieldsForTest } from "../src/tam/hubspot";

describe("HubSpot lifecycle stages", () => {
  it("maps HubSpot's standard stages and a portal's custom stage ids", () => {
    setHubspotConfigForTest({ schema: "hubspot_test", lifecycle_stages: { pipeline: ["1002"], prospect: ["1003"], lost: ["1004"] } });
    assert.equal(stageFromHubspot("customer"), "customer");
    assert.equal(stageFromHubspot("opportunity"), "pipeline");
    assert.equal(stageFromHubspot("lead"), "identified");
    assert.equal(stageFromHubspot("1003"), "prospect");
    assert.equal(stageFromHubspot("1002"), "pipeline");
    assert.equal(stageFromHubspot("1004"), "lost");
    assert.equal(stageFromHubspot("999"), "other");
    assert.equal(stageFromHubspot(""), null);
  });
  it("keeps the most off-limits stage when records disagree", () => {
    assert.equal(stricterStage("lost", "customer"), "customer");
    assert.equal(stricterStage("identified", "prospect"), "prospect");
    assert.equal(stricterStage(null, "lost"), "lost");
  });
  it("reads domain, website and additional domains", () => {
    assert.deepEqual(companyDomains({ dom: "Brand.com", web: "https://www.brand.com/shop", extra: "brand.ca;shop.brand.com" }).sort(), ["brand.ca", "brand.com", "shop.brand.com"]);
  });
});

describe("lifecycle filter + sync", () => {
  let db: Kysely<Database>;
  let drop: () => Promise<void>;
  // warehouse DateTime strings, N days ago
  const ago = (days: number) => new Date(Date.now() - days * 86400000).toISOString().slice(0, 19).replace("T", " ");
  const owners = [
    { id: "100", first: "Avery", last: "AE", email: "avery@x.com", active: true, teams: "111,222" },
    { id: "200", first: "Jordan", last: "Bulk", email: "jordan@x.com", active: true, teams: "333" },
    { id: "300", first: "Gone", last: "Rep", email: "gone@x.com", active: false, teams: "111" }, // inactive: never an AE
  ];
  const companies = [
    { id: "1", dom: "cust.com", web: null, extra: null, stage: "customer", last: "1970-01-01 00:00:00" },
    { id: "2", dom: "open.com", web: null, extra: null, stage: "1003", owner: "300" },
    { id: "3", dom: "qual.com", web: null, extra: null, stage: "1002", owner: "200" },
    { id: "4", dom: "lost.com", web: null, extra: null, stage: "1004", owner: "200", last: ago(200) },
    { id: "5", dom: "lost.com", web: null, extra: "dupe.com", stage: "1005", owner: "100", last: ago(5) }, // AE + newest contact win
    { id: "6", dom: "other.com", web: null, extra: "dupe.com", stage: "customer" }, // dupe.com: customer wins
    { id: "7", dom: null, web: null, extra: null, stage: "1001" }, // churned, matched by id only
    { id: "8", dom: "myshopify.com", web: null, extra: null, stage: "customer" }, // must not leak onto hosted stores
  ];
  const fake = (rows: unknown[], pad = 0) =>
    ({
      warehouse: {
        query: async (q: string) => ({
          results: q.includes("owner_team") ? owners : [...rows, ...Array.from({ length: pad }, (_, i) => ({ id: `p${i}`, dom: null, web: null, extra: null, stage: "1005" }))],
        }),
      },
    }) as unknown as Graphed;
  const domains = async (q: Record<string, string>) => {
    const p = parseFilters(q);
    assert.ok(p.ok);
    return (await searchAccounts(db, p.filters, 1, 200)).rows.map((r) => r.domain).sort();
  };

  before(async () => {
    ({ db, drop } = await freshDb("crm"));
    // A portal with custom lifecycle stages (numeric option ids) and an AE team, as clients/hubspot.json would set them.
    setHubspotConfigForTest({
      schema: "hubspot_test",
      min_companies: 1000,
      lifecycle_stages: { pipeline: ["1002"], prospect: ["1003"], churned: ["1001"], lost: ["1004"], identified: ["1005"] },
    });
    setHubspotFieldsForTest(["company.property_hs_additional_domains", "company.property_hubspot_owner_id", "owner_team.team_id"]);
    await db.insertInto("app_settings").values({ key: "crm_ae", value: JSON.stringify({ teams: ["111"], include: [], exclude: [] }) } as never).execute();
    for (const d of ["cust.com", "open.com", "qual.com", "lost.com", "dupe.com", "fresh.com", "byid.com", "ca.cust.com", "cust.myshopify.com"]) {
      await db.insertInto("accounts").values({ domain: d, crm_company_id: d === "byid.com" ? "7" : null, hosted_store: d.endsWith(".myshopify.com") }).execute();
    }
    await syncCrmLifecycle(db, fake(companies, 1000));
  });
  after(async () => drop());

  it("hides customers, open deals and churned by default", async () => {
    assert.deepEqual(await domains({}), ["cust.myshopify.com", "fresh.com", "lost.com"]);
  });
  it("only-show overrides the hidden list", async () => {
    assert.deepEqual(await domains({ crm_stage: "customer" }), ["ca.cust.com", "cust.com", "dupe.com"]); // subdomain inherits
    assert.deepEqual(await domains({ crm_stage: "prospect,pipeline" }), ["open.com", "qual.com"]);
    assert.deepEqual(await domains({ crm_stage: "not_in_hubspot" }), ["cust.myshopify.com", "fresh.com"]);
  });
  it("unchecking boxes shows those stages; none hides nothing", async () => {
    assert.deepEqual(await domains({ crm_exclude: "none,prospect,pipeline,churned,disqualified,competitor" }), ["ca.cust.com", "cust.com", "cust.myshopify.com", "dupe.com", "fresh.com", "lost.com"]);
    assert.equal((await domains({ crm_exclude: "none" })).length, 9);
  });
  it("refuses to clear stages on a near-empty warehouse read", async () => {
    await assert.rejects(syncCrmLifecycle(db, fake([])), /refusing/);
    assert.deepEqual(await domains({ crm_stage: "customer" }), ["ca.cust.com", "cust.com", "dupe.com"]);
  });
  it("owner: an active AE wins; inactive and non-AE owners count as not AE", async () => {
    assert.deepEqual(await domains({ owner: "ae", crm_exclude: "none" }), ["dupe.com", "lost.com"]); // dupe.com is an extra domain of company 5
    const notAe = await domains({ owner: "not_ae", crm_exclude: "none" });
    assert.ok(notAe.includes("open.com") && notAe.includes("qual.com") && notAe.includes("fresh.com") && !notAe.includes("lost.com"));
    assert.deepEqual(await domains({ owner: "200", crm_exclude: "none" }), ["qual.com"]);
    const opts = await ownerOptions(db);
    assert.equal(opts[0].owner_id, "100");
    assert.equal(opts[0].is_ae, true);
    assert.equal(opts.find((o) => o.owner_id === "300")?.is_ae, false);
  });
  it("not contacted uses the newest contact on every account, not just site visitors", async () => {
    const r = await domains({ not_contacted_days: "30", crm_exclude: "none" });
    assert.ok(!r.includes("lost.com") && !r.includes("dupe.com") && r.includes("cust.com") && r.includes("fresh.com"));
  });
  it("merged pickers: 12-month visits include the sheet flag; international; SaaS motion", async () => {
    await db.updateTable("accounts").set({ sig_website_visit: true, has_currency_selector: true, has_demo_cta: true }).where("domain", "=", "fresh.com").execute();
    assert.deepEqual(await domains({ visited_within_days: "365" }), ["fresh.com"]);
    assert.deepEqual(await domains({ visited_within_days: "30" }), []); // short windows stay Factors-only
    assert.deepEqual(await domains({ intl: "currency" }), ["fresh.com"]);
    assert.ok(!parseFilters({ intl: "either" }).ok);
    assert.deepEqual(await domains({ saas_motion: "demo" }), ["fresh.com"]);
  });
  it("clears a stage HubSpot no longer has", async () => {
    const r = await syncCrmLifecycle(db, fake(companies.filter((c) => c.id !== "2"), 1000));
    assert.equal(r.changed, 1);
    assert.ok((await domains({})).includes("open.com"));
  });
});
