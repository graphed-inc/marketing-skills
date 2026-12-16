import "./setup";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { aggregateAccount, foldRows, integrationLabel, isFreemail, signupDomains, type SignupPerson } from "../src/tam/signups";
import { setCompanyConfigForTest } from "../src/tam/company";

setCompanyConfigForTest({ name: "OurCo", site: "https://ourco.com", domains: ["ourco.com"], one_liner: "OurCo sells software.", category: "the job" });

const person = (o: Partial<SignupPerson>): SignupPerson => ({ cid: "1", email: "a@x.com", name: "A", title: null, linkedin: null, at: 1000, score: null, flag: null, integration: null, domains: ["x.com"], ...o });

describe("signups", () => {
  it("normalizes integration labels", () => {
    assert.equal(integrationLabel("SHOPIFY"), "Shopify");
    assert.equal(integrationLabel("amazon_seller"), "Amazon Seller");
    assert.equal(integrationLabel("True"), null);
    assert.equal(integrationLabel("true"), null);
    assert.equal(integrationLabel(""), null);
    assert.equal(integrationLabel(null), null);
  });

  it("falls back to the email domain unless it is a free mailbox or ours", () => {
    assert.deepEqual(signupDomains(["acme.com"], "me@gmail.com"), ["acme.com"]);
    assert.deepEqual(signupDomains([], "me@Acme.com"), ["acme.com"]);
    assert.deepEqual(signupDomains([], "me@gmail.com"), []);
    assert.deepEqual(signupDomains([], "me@ourco.com"), []);
    assert.deepEqual(signupDomains(["gmail.com", "ourco.com"], "me@acme.com"), ["acme.com"]);
    assert.deepEqual(signupDomains([], null), []);
    assert.ok(isFreemail("Yahoo.com"));
  });

  it("aggregates per account", () => {
    const a = aggregateAccount([
      person({ cid: "1", at: 1000, email: "old@x.com", score: 5, flag: false, integration: "Shopify" }),
      person({ cid: "2", at: 3000, email: "new@x.com", name: "New", title: "VP Marketing", score: 2, flag: null, integration: null }),
      person({ cid: "3", at: 2000, score: null, flag: true, integration: "Amazon" }),
    ])!;
    assert.equal(a.signupAt, 3000);
    assert.equal(a.email, "new@x.com");
    assert.equal(a.title, "VP Marketing");
    assert.equal(a.score, 5);
    assert.equal(a.flag, true);
    assert.equal(a.integration, "Amazon");
    const none = aggregateAccount([person({})])!;
    assert.equal(none.score, null);
    assert.equal(none.flag, null);
    assert.equal(aggregateAccount([]), null);
  });

  it("folds warehouse rows into one person with company domains", () => {
    const base = { cid: "9", email: "Bo@acme.com", first: "Bo", last: "Z", title: "Marketing", li: "https://linkedin.com/in/Bo-Z/", at: "2026-07-09 04:48:14.352000", score: "3", flag: "true", integ: "SHOPIFY", extra: null };
    const [p] = foldRows([{ ...base, dom: "acme.com", web: null }, { ...base, dom: null, web: "https://www.acme.co" }]);
    assert.deepEqual(p.domains.sort(), ["acme.co", "acme.com"]);
    assert.equal(p.score, 3);
    assert.equal(p.flag, true);
    assert.equal(p.integration, "Shopify");
    assert.equal(p.linkedin, "https://www.linkedin.com/in/bo-z");
    assert.equal(p.name, "Bo Z");
  });
});
