import "./setup";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createApiKey, parseScopes, redactAccount, redactDetail, verifyApiKey } from "../src/tam/apikeys";
import { cell } from "../src/tam/export";
import { escLike, parseFilters, showsCustomers } from "../src/tam/query";
import { API_LIMITS, RateLimiter } from "../src/tam/rate-limit";

describe("CSV cells", () => {
  it("neutralizes spreadsheet formulas", () => {
    assert.equal(cell("=HYPERLINK(\"http://x.example\")"), `"'=HYPERLINK(""http://x.example"")"`);
    assert.equal(cell("+1 call me"), "'+1 call me");
    assert.equal(cell("-cmd"), "'-cmd");
    assert.equal(cell("@SUM(A1)"), "'@SUM(A1)");
    assert.equal(cell("\tx"), "'\tx");
    assert.equal(cell("\rx"), `"'\rx"`);
  });
  it("leaves numbers and plain text alone", () => {
    assert.equal(cell(-0.25), "-0.25");
    assert.equal(cell("-12"), "-12");
    assert.equal(cell("+3.5e2"), "+3.5e2");
    assert.equal(cell("Acme, Inc."), `"Acme, Inc."`);
    assert.equal(cell(null), "");
  });
});

describe("read API helpers", () => {
  it("escapes LIKE wildcards and backslashes", () => {
    assert.equal(escLike("a_b%c\\"), "a\\_b\\%c\\\\");
  });
  it("knows which filters can show customers", () => {
    const f = (q: string) => {
      const r = parseFilters(new URLSearchParams(q));
      assert.ok(r.ok);
      return r.filters;
    };
    assert.equal(showsCustomers(f("")), false);
    assert.equal(showsCustomers(f("crm_exclude=none")), true);
    assert.equal(showsCustomers(f("crm_exclude=pipeline")), true);
    assert.equal(showsCustomers(f("crm_stage=customer")), true);
    assert.equal(showsCustomers(f("crm_stage=pipeline")), false);
  });
  it("parses scopes and refuses unknown ones", () => {
    assert.deepEqual(parseScopes("contacts, customers,contacts"), ["contacts", "customers"]);
    assert.deepEqual(parseScopes(undefined), []);
    assert.throws(() => parseScopes("admin"), /unknown scope/);
  });
  it("redacts people", () => {
    assert.deepEqual(redactAccount({ id: "1", champion_name: "Jane Doe", signup_email: "jane@acme.example", money_hire_title: "VP" }), { id: "1", champion_name: null, signup_email: null, money_hire_title: "VP" });
    const d = redactDetail({ account: { id: "1", signup_name: "Jane" }, observations: [{ field_key: "signup_name" }, { field_key: "revenue_annual_usd" }], contacts: [{ x: 1 }], recent: [{ y: 1 }] });
    assert.deepEqual(d, { account: { id: "1", signup_name: null }, observations: [{ field_key: "revenue_annual_usd" }], contacts: [], recent: [] });
    const withRequests = redactDetail({
      account: { id: "1" }, observations: [], contacts: [], recent: [],
      requests: [{ id: "7", status: "done", result: { steps: [{ step: "Key contacts", found: [{ name: "Jane Doe", email: "jane@acme.example" }] }] } }],
    });
    assert.deepEqual(withRequests.requests, [{ id: "7", status: "done", result: null }]);
    assert.ok(!JSON.stringify(withRequests).includes("jane@acme.example"));
  });
  it("token bucket: 60 a minute, then 429 until it refills", () => {
    let t = 0;
    const rl = new RateLimiter(() => t);
    for (let i = 0; i < 60; i++) assert.ok(rl.take("k:read", API_LIMITS.read).ok);
    const no = rl.take("k:read", API_LIMITS.read);
    assert.equal(no.ok, false);
    assert.equal(no.retryAfterSec, 1);
    assert.ok(rl.take("other:read", API_LIMITS.read).ok); // per key
    t += 1000;
    assert.ok(rl.take("k:read", API_LIMITS.read).ok);
    for (let i = 0; i < 10; i++) assert.ok(rl.take("k:export", API_LIMITS.export).ok);
    assert.equal(rl.take("k:export", API_LIMITS.export).ok, false);
  });
});

describe("API keys against Postgres", () => {
  it("scopes, expiry and last_used_at", async () => {
    const { freshDb } = await import("./helpers");
    const { db, drop } = await freshDb("apikeys");
    try {
      const plain = await createApiKey(db, "plain", "test");
      const v = await verifyApiKey(db, `Bearer ${plain.key}`);
      assert.deepEqual(v, { id: plain.id, name: "plain", scopes: [] });
      const used = await db.selectFrom("api_keys").select("last_used_at").where("id", "=", plain.id).executeTakeFirstOrThrow();
      assert.ok(used.last_used_at);
      const wide = await createApiKey(db, "wide", "test", { scopes: ["contacts", "customers"] });
      assert.deepEqual((await verifyApiKey(db, `Bearer ${wide.key}`))?.scopes, ["contacts", "customers"]);
      const soon = await createApiKey(db, "soon", "test", { expiresAt: new Date(Date.now() + 60_000) });
      assert.ok(await verifyApiKey(db, `Bearer ${soon.key}`));
      await db.updateTable("api_keys").set({ expires_at: new Date(Date.now() - 1000) }).where("id", "=", soon.id).execute();
      assert.equal(await verifyApiKey(db, `Bearer ${soon.key}`), null);
      await assert.rejects(createApiKey(db, "past", "test", { expiresAt: new Date(Date.now() - 1000) }), /future/);
      assert.equal(await verifyApiKey(db, "Bearer tam_wrongwrongwrongwrongwrong"), null);
    } finally {
      await drop();
    }
  });
});
