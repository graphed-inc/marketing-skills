import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { lostToSlug } from "../src/tam/crm-deals";
import { nextRenewal, whyNow, whyNowLine } from "../src/tam/why-now";

const NOW = Date.parse("2026-11-05T12:00:00Z");
const daysAgo = (d: number) => new Date(NOW - d * 86400000);

test("lostToSlug maps HubSpot competitor_used options", () => {
  assert.equal(lostToSlug("rivalco"), "rivalco");
  assert.equal(lostToSlug("Rival Co"), "rivalco");
  assert.equal(lostToSlug(" otherco.example "), "otherco");
  assert.equal(lostToSlug("OtherCo"), "otherco");
  assert.equal(lostToSlug("agency"), "agency");
  for (const v of ["none", "unknown", "other", "", null, "datarex"]) assert.equal(lostToSlug(v), null);
});

test("whyNow ranks hot reasons first and words them for reps", () => {
  const tags = whyNow({
    web_last_visit: daysAgo(3),
    last_high_intent_class: "pricing",
    last_high_intent_at: daysAgo(3),
    crm_lost_to: "rivalco",
    crm_lost_at: daysAgo(300),
    next_renewal: new Date(NOW + 65 * 86400000),
    competitor_tech: { rivalco: "confirmed", otherco: "likely" },
    store_created_date: daysAgo(400),
    has_currency_selector: true,
  }, NOW);
  assert.deepEqual(tags.map((t) => t.key), ["visit14", "high_intent", "renewal", "lost", "competitor", "young_store", "intl"]);
  assert.equal(tags.find((t) => t.key === "renewal")!.label, "RivalCo renewal in ~65d");
  assert.equal(tags.find((t) => t.key === "lost")!.label, "Lost to RivalCo · 10 mo ago");
  // the tool they were lost to isn't repeated as "Uses"
  assert.equal(tags.find((t) => t.key === "competitor")!.label, "Uses OtherCo");
  assert.equal(whyNowLine(tags), "On our site 3d ago; Viewed pricing; RivalCo renewal in ~65d");
});

test("whyNow skips expired flags, old visits and far-off renewals", () => {
  const tags = whyNow({
    web_last_visit: daysAgo(45),
    sig_new_leader: true,
    signal_expires: { sig_new_leader: daysAgo(1).toISOString() },
    crm_lost_to: "manual",
    crm_lost_at: daysAgo(30),
    next_renewal: new Date(NOW + 335 * 86400000),
  }, NOW);
  assert.deepEqual(tags.map((t) => t.label), ["Lost to doing it by hand · 30d ago"]);
});

test("nextRenewal: rep-entered date while ahead, else the next anniversary", () => {
  const iso = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;
  assert.equal(iso(nextRenewal({ crm_lost_to: "rivalco", crm_lost_at: "2025-12-20" }, NOW)), "2026-12-20");
  assert.equal(iso(nextRenewal({ crm_lost_to: "rivalco", crm_lost_at: "2025-03-01" }, NOW)), "2027-03-01");
  assert.equal(iso(nextRenewal({ crm_lost_to: "otherco", crm_lost_at: "2025-03-01", crm_competitor_renewal: "2027-08-01" }, NOW)), "2027-08-01");
  assert.equal(iso(nextRenewal({ crm_lost_to: "rivalco", crm_competitor_renewal: "2026-08-31" }, NOW)), "2027-08-31");
  assert.equal(nextRenewal({ crm_lost_to: null, crm_lost_at: "2025-03-01" }, NOW), null);
  assert.equal(nextRenewal({ crm_lost_to: "agency", crm_lost_at: "2025-03-01" }, NOW), null);
});
