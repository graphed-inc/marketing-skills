import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { extractIntegrationGaps as ex, integrationLabel, parseShipped, shipIntegration, unshipIntegration } from "../src/tam/integrations";
import { setCompanyConfigForTest } from "../src/tam/company";

setCompanyConfigForTest({
  name: "OurCo", site: "https://ourco.com", domains: ["ourco.com"], one_liner: "OurCo sells software.", category: "the job",
  competitors: [{ key: "rivalco", name: "RivalCo", domains: ["rivalco.com"] }],
});

const s = (t: string) => ex(t, { structured: true });

test("structured deal field: casings and variants", () => {
  assert.deepEqual(s("Google Ads"), ["google_ads"]);
  assert.deepEqual(s("google adwords"), ["google_ads"]);
  assert.deepEqual(s("Stripe"), ["stripe"]);
  assert.deepEqual(s("Salesforce"), ["salesforce"]);
  assert.deepEqual(s("Klaviyo\n"), ["klaviyo"]);
  assert.deepEqual(s("QBO"), ["quickbooks"]);
  assert.deepEqual(s("Quick books"), ["quickbooks"]);
  assert.deepEqual(s("Zoho"), ["zoho_crm"]);
  assert.deepEqual(s("Woo"), ["woocommerce"]);
  assert.deepEqual(s("Facebook Ads, GA4").sort(), ["ga4", "meta_ads"]);
});

test("structured: several products in one value", () => {
  assert.deepEqual(s("Salesforce, Amazon").sort(), ["amazon", "salesforce"]);
  assert.deepEqual(s("Amazon, Shopify, Stripe").sort(), ["amazon", "shopify", "stripe"]);
  assert.deepEqual(s("HubSpot and WooCommerce").sort(), ["hubspot", "woocommerce"]);
  assert.deepEqual(s("Salesforce Commerce Cloud"), ["salesforce_commerce"]);
});

test("junk is ignored", () => {
  for (const j of ["None", "none", "N/A", "n/a", "NA", "na", "TBD", "", "  ", "Will ask for the names", "API"]) assert.deepEqual(s(j), [], j);
  assert.deepEqual(ex(null), []);
});

test("unknown short values keep their own slug; long ones are not slugged", () => {
  assert.deepEqual(s("Design Manager"), ["design_manager"]);
  assert.deepEqual(s("Canada"), ["canada"]);
  assert.deepEqual(s("They have some Apache system and a lot more words here to run long"), []);
});

test("sentences: distinctive names only, stack context ignored", () => {
  assert.deepEqual(ex("Needs a Klaviyo integration; OurCo only syncs email lists by CSV upload."), ["klaviyo"]);
  assert.deepEqual(ex("Prospect uses HubSpot and Stripe and needs a Marketo sync"), ["marketo"]); // weak names are stack context
  assert.deepEqual(ex("Prospect runs Magento, which we lack an integration for"), ["magento"]);
  assert.deepEqual(ex("Lacked Salesforce Commerce integration, which the rep said was needed"), ["salesforce_commerce"]);
  assert.deepEqual(ex("OurCo only integrates with Shopify; prospect sells through Amazon, which OurCo doesn't support."), ["amazon"]);
  assert.deepEqual(ex("Went with RivalCo because OurCo lacked bulk CSV upload"), []);
  assert.deepEqual(ex("Chose RivalCo; OurCo lacked a Google Ads integration"), ["google_ads"]);
  assert.deepEqual(ex("They run a homegrown CRM that nothing connects to"), ["custom"]);
});

test("labels", () => {
  assert.equal(integrationLabel("google_ads"), "Google Ads");
  assert.equal(integrationLabel("salesforce_commerce"), "Salesforce Commerce Cloud");
  assert.equal(integrationLabel("design_manager"), "Design Manager");
});

test("shipped registry parsing and edits", () => {
  const list = parseShipped(JSON.stringify([{ slug: "klaviyo", shipped_at: "2026-10-01", note: "v1" }, { slug: "BAD SLUG", shipped_at: "2026-10-01" }, { slug: "x", shipped_at: "nope" }]));
  assert.equal(list.length, 1);
  const two = shipIntegration(list, { slug: "google_ads", shipped_at: "2026-11-01", note: "" });
  assert.deepEqual(two.map((e) => e.slug), ["google_ads", "klaviyo"]);
  assert.deepEqual(unshipIntegration(two, "klaviyo").map((e) => e.slug), ["google_ads"]);
  assert.deepEqual(parseShipped("not json"), []);
  assert.deepEqual(parseShipped(""), []);
});
