import "./setup";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { Kysely } from "kysely";
import type { Database } from "../src/db/types";
import { salesCallBackfillCompanies } from "../src/tam/call-intel";
import { freshDb } from "./helpers";
import type { Graphed } from "@graphed-inc/sdk";
import { newGateReport, qualify, type Decision, type QualifyContext } from "../src/tam/factors-gate";
import { SALES_CALL_SOURCE, salesCallNoteFilter } from "../src/tam/call-intel";
import { TAM_SOURCES, TARGETS, collectSalesCalls, domainsInTam, findSalesCallCompanies, notInTam, reasonBucket } from "../src/tam/prospect-sources";
import { parseFilters } from "../src/tam/query";
import { setHubspotConfigForTest } from "../src/tam/hubspot";
import { setCompanyConfigForTest } from "../src/tam/company";

setCompanyConfigForTest({
  name: "OurCo", site: "https://ourco.com", domains: ["ourco.com"], one_liner: "OurCo sells software.", category: "the job",
  competitors: [{ key: "rivalco", name: "RivalCo", domains: ["rivalco.com"] }],
});

const fake = (rows: unknown[]) => ({ warehouse: { query: async () => ({ results: rows }) } }) as unknown as Graphed;

describe("sales_call source", () => {
  it("is a free target with the size floor waived and its own label", () => {
    assert.equal(TARGETS.sales_call.apollo, null);
    assert.equal(TARGETS.sales_call.sizeFloorWaived, true);
    assert.equal(TARGETS.sales_call.tamSource, "Sales call (not in TAM sheet)");
    assert.equal(TAM_SOURCES.sales_call, SALES_CALL_SOURCE);
    for (const k of ["hubspot", "storeleads_new", "funding", "champion"] as const) assert.ok(!TARGETS[k].sizeFloorWaived);
  });

  it("found_by accepts sales_call", () => {
    const p = parseFilters({ found_by: "sales_call" });
    assert.ok(p.ok);
  });

  it("uses call intel's note filter, from clients/hubspot.json call_notes", () => {
    setHubspotConfigForTest({ schema: "hubspot_test" });
    assert.match(salesCallNoteFilter(), /'app\.fireflies\.ai'/);
    assert.doesNotMatch(salesCallNoteFilter(), /not match/);
    setHubspotConfigForTest({ schema: "hubspot_test", call_notes: { host: "app.recorder.example", exclude_markers: ["AI RESEARCH", "Account snapshot"] } });
    assert.match(salesCallNoteFilter(), /'app\.recorder\.example'/);
    assert.match(salesCallNoteFilter(), /\(\?i\)\(AI RESEARCH\|Account snapshot\)/);
    setHubspotConfigForTest({ schema: "hubspot_test", call_notes: { exclude_markers: ["x') or 1=1 --"] } });
    assert.throws(() => salesCallNoteFilter(), /exclude_markers/);
    setHubspotConfigForTest({ schema: "hubspot_test", call_notes: { host: "evil'host" } });
    assert.throws(() => salesCallNoteFilter(), /call_notes.host/);
  });

  it("collector skips customers, disqualified, partners, vendors, free-mail and blocked domains", async () => {
    setHubspotConfigForTest({
      schema: "hubspot_test",
      lifecycle_stages: { lost: ["1004"], disqualified: ["1006"], churned: ["1001"], identified: ["1005"], prospect: ["1003"] },
    });
    const row = (id: string, dom: string | null, stage: string | null, ty = "", extra: string | null = null) => ({ id, dom, web: null, extra, name: id, stage, ty, notes: 2, last_at: "2026-10-01 10:00:00" });
    const found = await findSalesCallCompanies(fake([
      row("1", "good.com", "1004"), // lost: kept
      row("2", "cust.com", "customer"),
      row("3", "dq.com", "1006"),
      row("4", "churn.com", "1001"),
      row("5", "firm.com", "1005", "PARTNER"),
      row("6", "vend.com", "1005", "VENDOR"),
      row("7", "gmail.com", "1005"),
      row("8", null, "1005"),
      row("9", "rivalco.com", "1005"), // a competitor (clients/company.json)
      row("10", "multi.com", "1005", "", "multi.ca;shop.multi.com"),
      row("11", "open.com", "1003"), // open deal: kept (call intel and plays handle the stage)
    ]));
    assert.deepEqual(found.companies.map((c) => c.id), ["1", "10", "11"]);
    assert.equal(found.companiesWithNotes, 11);
    assert.equal(found.skipped["HubSpot stage customer"], 1);
    assert.equal(found.skipped["no usable domain"], 1);
    assert.deepEqual(found.companies[1].domains.sort(), ["multi.ca", "multi.com", "shop.multi.com"]);
    // in the TAM under any of its domains → not collected
    assert.deepEqual(notInTam(found.companies, new Set(["multi.ca"])).map((c) => c.id), ["1", "11"]);
  });

  it("the gate dry run records a decision and writes nothing (HubSpot exclusion needs no network)", async () => {
    const dry = new Map<string, Decision>();
    const ctx: QualifyContext = {
      db: null as never, graphed: {} as Graphed, target: TARGETS.sales_call, report: newGateReport(), dry,
      crm: new Map([["x.com", { id: "1", segment: null, name: "X", country: null, state: null, industry: null, employees: null, revenue: null, excluded: "already a customer (HubSpot)" }]]),
    };
    assert.equal(await qualify(ctx, "x.com"), "decided");
    assert.equal(dry.get("x.com")?.status, "rejected");
    assert.equal(ctx.report.rejected, 1);
  });

  it("buckets gate reasons for the dry-run summary", () => {
    assert.equal(reasonBucket("no segment: not a Store Leads store and not shown to be software (HubSpot industry x)"), "no segment (not a store, not shown to be software)");
    assert.equal(reasonBucket("not retail: Store Leads category /Finance/Banking"), "not retail (store category or HubSpot industry)");
    assert.equal(reasonBucket("agency / accounting / consulting firm (partner motion, not TAM)"), "agency / accounting / consulting firm");
  });
});

describe("sales_call collector writes", () => {
  let db: Kysely<Database>;
  let drop: () => Promise<void>;
  before(async () => {
    ({ db, drop } = await freshDb("salescall"));
    await db.insertInto("accounts").values([{ domain: "intam.com", aliases: ["alias-of-intam.com"] }]).execute();
    await db.insertInto("prospect_candidates").values([
      { domain: "pend.com", source: "hubspot", source_ref: "{}" },
      { domain: "small.com", source: "hubspot", source_ref: "{}", gate_status: "rejected", gate_reason: "not SaaS: x" },
      { domain: "removed.com", source: "hubspot", source_ref: "{}", gate_status: "rejected", gate_reason: "rejected by reviewer: no" },
    ]).execute();
  });
  after(async () => drop());

  it("queues companies not in the TAM, moves undecided ones from other sources, leaves reviewer removals alone", async () => {
    const row = (id: string, dom: string, extra: string | null = null) => ({ id, dom, web: null, extra, name: id, stage: "1005", ty: "", notes: 1, last_at: "2026-10-01 10:00:00" });
    const g = { isConfigured: () => true, warehouse: { query: async () => ({ results: [row("1", "new.com"), row("2", "intam.com"), row("3", "other.com", "alias-of-intam.com"), row("4", "pend.com"), row("5", "small.com"), row("6", "removed.com")] }) } } as unknown as Graphed;
    assert.deepEqual([...(await domainsInTam(db, ["intam.com", "alias-of-intam.com", "x.com"]))].sort(), ["alias-of-intam.com", "intam.com"]);
    const r = await collectSalesCalls(db, g);
    assert.deepEqual(r, { found: 6, notInTam: 4, queued: 3 }); // new, pend and small; removed.com is final
    const rows = await db.selectFrom("prospect_candidates").select(["domain", "source", "gate_status"]).orderBy("domain").execute();
    assert.deepEqual(rows.map((x) => `${x.domain}:${x.source}:${x.gate_status}`), ["new.com:sales_call:pending", "pend.com:sales_call:pending", "removed.com:hubspot:rejected", "small.com:sales_call:pending"]);
    assert.equal((await collectSalesCalls(db, g)).queued, 0); // idempotent
  });

  it("call intel reads the whole history of sales-call accounts until every note is read", async () => {
    await db.insertInto("accounts").values([{ domain: "sc1.com", tam_source: "Sales call (not in TAM sheet)", crm_company_id: "77" }, { domain: "sc2.com", tam_source: "Sales call (not in TAM sheet)", crm_company_id: "78" }, { domain: "plain.com", crm_company_id: "79" }]).execute();
    assert.deepEqual((await salesCallBackfillCompanies(db)).sort(), ["77", "78"]);
    const sc1 = await db.selectFrom("accounts").select("id").where("domain", "=", "sc1.com").executeTakeFirstOrThrow();
    await db.insertInto("call_extractions").values({ source: "note", source_id: "n1", text_hash: "h", status: "done", occurred_at: new Date(), account_ids: [sc1.id] } as never).execute();
    assert.deepEqual(await salesCallBackfillCompanies(db), ["78"]); // sc1 fully read, sc2 not yet
  });
});
