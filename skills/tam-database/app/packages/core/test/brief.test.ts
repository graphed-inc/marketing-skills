import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildBrief, rankContacts, type BriefAccount } from "../src/tam/brief";
import { companyCategory } from "../src/tam/company";

const CAT = companyCategory();
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const NOW = Date.parse("2026-11-12T12:00:00Z");
const daysAgo = (d: number) => new Date(NOW - d * 86400000);
const inDays = (d: number) => new Date(NOW + d * 86400000);

const base: BriefAccount = { name: "Acme Goods", domain: "acme.com", tam_segment: "ecommerce", ecom_subsegment: "Beauty", platform: "Shopify", revenue_annual_usd: "12400000", hq_city: "Denver", hq_state: "CO" };

test("an empty account gives a summary, no lines, no opener", () => {
  const b = buildBrief({ domain: "x.com" }, { now: NOW });
  assert.equal(b.lines.length, 0);
  assert.equal(b.opener, null);
  assert.equal(b.contacts.length, 0);
  assert.match(b.summary, /^x\.com/);
});

test("who line and tool line carry source and renewal basis", () => {
  const b = buildBrief({ ...base, call_tool: "rivalco", call_renewal: inDays(60), call_renewal_basis: "stated" }, { now: NOW });
  const who = b.lines.find((l) => l.label === "Who they are")!.text;
  assert.match(who, /E-commerce \(Beauty\), on Shopify, about \$12M a year, based in Denver, CO/);
  const tool = b.lines.find((l) => l.label === "What they use today")!.text;
  assert.match(tool, /RivalCo \(said on a call\)/);
  assert.match(tool, /a date they gave us/);
});

test("stated renewal wins the opener and is worded as a fact from our notes", () => {
  const b = buildBrief({ ...base, call_tool: "rivalco", call_renewal: inDays(60), call_renewal_basis: "stated", call_quote: "Reporting eats a week every month", call_pain_tags: ["manual_work" as never] }, { now: NOW });
  assert.match(b.opener!, /^From our notes, your RivalCo renewal is around Jan 2027/);
});

test("estimated renewal is a question, never a fact", () => {
  const b = buildBrief({ ...base, crm_lost_to: "rivalco", crm_lost_at: new Date("2025-12-20T00:00:00Z") }, { now: NOW });
  assert.match(b.lines.find((l) => l.label === "What they use today")!.text, /estimate/);
  assert.match(b.opener!, /^Does your RivalCo agreement come up for renewal around Dec 2026\?/);
});

test("due revisit date uses the lost reason and their own words for when", () => {
  const b = buildBrief({ ...base, lost_reason: "price", lost_reason_at: daysAgo(200), lost_revisit: daysAgo(5), lost_revisit_when: "After Q3 planning" }, { now: NOW });
  assert.match(b.opener!, /check back after Q3 planning/);
  assert.match(b.opener!, /budget was the sticking point/);
  assert.match(b.lines.find((l) => l.label === "History with us")!.text, /Deal lost in Apr 2026: price \/ budget/);
});

test("revisit not due falls through", () => {
  const b = buildBrief({ ...base, lost_reason: "price", lost_reason_at: daysAgo(200), lost_revisit: inDays(200) }, { now: NOW });
  assert.equal(b.opener, null);
});

test("pain with a quote beats a new hire; a hire beats a site visit", () => {
  const pain = buildBrief({ ...base, call_pains: ["Manual reporting"], call_quote: "We lose a week every month.", money_hire_title: "Head of Growth", money_hire_start: daysAgo(20), money_hire_name: "Dana Lee" }, { now: NOW });
  assert.match(pain.opener!, /you said “We lose a week every month”\./);
  const hire = buildBrief({ ...base, money_hire_title: "Head of Growth", money_hire_start: daysAgo(20), money_hire_name: "Dana Lee", web_last_visit: daysAgo(2) }, { now: NOW });
  assert.match(hire.opener!, /^Hi Dana, congrats on the new Head of Growth role/);
});

test("site visit wording never mentions the visit; pricing and compare differ", () => {
  const pricing = buildBrief({ ...base, web_last_visit: daysAgo(2), last_high_intent_class: "pricing", last_high_intent_at: daysAgo(2) }, { now: NOW });
  const plain = buildBrief({ ...base, web_last_visit: daysAgo(2) }, { now: NOW });
  const compare = buildBrief({ ...base, web_last_visit: daysAgo(2), last_high_intent_class: "compare", last_high_intent_at: daysAgo(2) }, { now: NOW });
  for (const b of [pricing, plain, compare]) assert.doesNotMatch(b.opener!, /visit|saw you|website|pricing page/i);
  assert.notEqual(pricing.opener, plain.opener);
  assert.notEqual(pricing.opener, compare.opener);
});

test("growth signals come last; nothing at all gives null", () => {
  const plus = buildBrief({ ...base, store_breakout: ["Upgraded to Shopify Plus"] }, { now: NOW });
  assert.match(plus.opener!, /more volume and more channels/);
  assert.doesNotMatch(plus.opener!, /checkout/i);
  assert.equal(buildBrief(base, { now: NOW }).opener, null);
});

test("what changed lists dated tags newest first and skips future renewals", () => {
  const b = buildBrief({ ...base, web_last_visit: daysAgo(2), money_hire_title: "VP Marketing", money_hire_start: daysAgo(40), money_hire_name: "A B", call_tool: "rivalco", call_renewal: inDays(30), call_renewal_basis: "stated" }, { now: NOW });
  const text = b.lines.find((l) => l.label === "What changed")!.text;
  assert.ok(text.indexOf("On our site") < text.indexOf("VP Marketing"));
  assert.doesNotMatch(text, /renewal in/);
});

test("contacts are ranked hire, champion, buyer titles, same function, others, and merged with the table", () => {
  const out = rankContacts(
    { ...base, money_hire_name: "Dana Lee", money_hire_title: "Head of Growth", money_hire_start: daysAgo(30), champion_name: "Sam Roy", champion_from: "Zed Co" },
    [
      { full_name: "Pat Office", title: "Office Manager", work_email: "pat@acme.com" },
      { full_name: "Jo Mkt", title: "Director of Marketing", linkedin_url: "https://linkedin.com/in/jo" },
      { full_name: "Ann Growth", title: "Growth Specialist" },
      { full_name: "dana lee", title: "Head of Growth", work_email: "dana@acme.com", linkedin_url: "https://linkedin.com/in/dana" },
      { full_name: "Sam Roy", title: "CMO" },
    ],
    NOW,
  );
  assert.deepEqual(out.map((c) => c.name), ["Dana Lee", "Sam Roy", "Jo Mkt", "Ann Growth", "Pat Office"]);
  assert.equal(out[0].email, "dana@acme.com");
  assert.equal(out[0].linkedin, "https://linkedin.com/in/dana");
  assert.match(out[0].why!, /New in the role since Oct 2026/);
  assert.equal(out[1].title, "CMO");
});

test("an old money hire is not flagged as new", () => {
  const out = rankContacts({ ...base, money_hire_name: "Old Hire", money_hire_title: "CMO", money_hire_start: daysAgo(400) }, [], NOW);
  assert.equal(out.length, 0);
});

test("each contact gets the opener in their own name; only the new hire gets the congrats", () => {
  const b = buildBrief(
    { ...base, money_hire_title: "Head of Growth", money_hire_start: daysAgo(20), money_hire_name: "Dana Lee" },
    { contacts: [{ full_name: "Dana Lee", title: "Head of Growth" }, { full_name: "Sam Roy", title: "CMO" }], now: NOW },
  );
  assert.match(b.opener!, /^Hi Dana, congrats on the new Head of Growth role/);
  const dana = b.contacts.find((c) => c.name === "Dana Lee")!;
  const sam = b.contacts.find((c) => c.name === "Sam Roy")!;
  assert.equal(dana.opener, b.opener);
  assert.match(sam.opener!, /^Hi Sam, congrats on the new leadership hire\./);
});

test("a general opener is greeted by first name with the first letter lowered", () => {
  const b = buildBrief({ ...base, web_last_visit: daysAgo(2) }, { contacts: [{ full_name: "Pat Kim", title: "VP Marketing" }], now: NOW });
  assert.match(b.opener!, new RegExp(`^${esc(CAT.charAt(0).toUpperCase() + CAT.slice(1))} tends`));
  assert.match(b.contacts[0].opener!, new RegExp(`^Hi Pat, ${esc(CAT)} tends`));
});

test("a fresh model-written opener replaces the rules and is greeted per contact; a stale one doesn't", () => {
  const fresh = buildBrief({ ...base, web_last_visit: daysAgo(2), opener_text: "Brands your size usually lose track of which channel pays back. Want a look?", opener_at: daysAgo(3) }, { contacts: [{ full_name: "Pat Kim", title: "VP Marketing" }], now: NOW });
  assert.equal(fresh.opener, "Brands your size usually lose track of which channel pays back. Want a look?");
  assert.match(fresh.contacts[0].opener!, /^Hi Pat, brands your size/);
  const stale = buildBrief({ ...base, web_last_visit: daysAgo(2), opener_text: "Old line here, long enough.", opener_at: daysAgo(90) }, { now: NOW });
  assert.match(stale.opener!, new RegExp(`^${esc(CAT.charAt(0).toUpperCase() + CAT.slice(1))} tends`));
});
