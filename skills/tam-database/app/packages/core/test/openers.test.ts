import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { company } from "../src/tam/company";
import { openerFacts, openerProblems, openerSystemPrompt } from "../src/tam/openers";

const detail = (account: Record<string, unknown>, activity: Record<string, unknown> | null = null, contacts: Record<string, unknown>[] = []) =>
  ({ account: { id: "1", domain: "acme.com", ...account }, activity, contacts, observations: [], runs: [], requests: [], recent: [] }) as never;

test("repeat visits plus a known business = engaged; one visit or thin data = signal", () => {
  const biz = { name: "Acme", tam_segment: "ecommerce", ecom_subsegment: "Beauty", platform: "Shopify", revenue_annual_usd: "12000000", hq_state: "TX", employee_range: "11-50" };
  const visits = { quality: "ok", web_active_days_30d: 3, web_sessions_90d: 5, web_last_visit: new Date(), pages_30d: { "ourco.example/blog/marketing-attribution-guide": 3 }, top_page_30d: "ourco.example/blog/marketing-attribution-guide", app_sessions_30d: 0 };
  const engaged = openerFacts(detail(biz, visits));
  assert.equal(engaged.tier, "engaged");
  assert.match(engaged.research.join(" "), /marketing attribution/);
  assert.equal(openerFacts(detail(biz, { ...visits, web_active_days_30d: 1, web_sessions_90d: 1 })).tier, "signal");
  assert.equal(openerFacts(detail({ name: "Thin" }, visits)).tier, "signal");
});

test("the system prompt carries the company's own facts, claims and offers", () => {
  const p = openerSystemPrompt();
  const c = company();
  assert.match(p, new RegExp(c.name));
  for (const v of c.value_props ?? []) assert.ok(p.includes(v));
  for (const o of c.offers ?? []) assert.ok(p.includes(o));
});

test("lines that mention visits, use em dashes or run long are rejected", () => {
  assert.deepEqual(openerProblems("Brands your size usually lose track of which channel pays back. Want a look?"), []);
  assert.ok(openerProblems("Saw you visited our pricing page. Want help?").length > 0);
  assert.ok(openerProblems("Attribution — it's a lot. Want help?").length > 0);
  assert.ok(openerProblems("x".repeat(290)).length > 0);
  assert.ok(openerProblems("Want a short checklist for comparing tools?").length > 0);
  assert.ok(openerProblems("New CMO, new review. Who handles your reporting today?").length > 0);
  assert.deepEqual(openerProblems("A new CMO usually inherits reporting as is. We connect every channel into one warehouse and run the agents for you. Worth a look?"), []);
});
