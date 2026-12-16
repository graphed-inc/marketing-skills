import "./setup";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { decideDeparture, founderBucket, founderRank } from "../src/tam/contacts-refresh";

describe("founderBucket", () => {
  it("matches founders, owners and top executives", () => {
    for (const t of ["Founder", "Co-Founder & CEO", "Cofounder", "Owner", "Founder and Owner", "CEO", "Chief Executive Officer", "President", "Managing Director", "Co-Owner", "Founder & CEO at Acme"]) assert.equal(founderBucket(t), "founder", t);
  });
  it("rejects VPs, assistants, advisers, former and function owners", () => {
    for (const t of ["Vice President", "VP of Sales", "Executive Vice President", "Assistant to the CEO", "Associate Founder", "Office of the CEO", "Chief of Staff to the CEO", "Board Member", "Advisor", "Former CEO", "Ex-Founder", "Intern", "Product Owner", "Account Owner", "Process Owner", "Franchise Owner", "Deputy CEO", "Marketing Manager", "", null, undefined]) assert.equal(founderBucket(t as string), null, String(t));
  });
  it("ranks founder over CEO/owner over president", () => {
    assert.ok(founderRank("Co-Founder") > founderRank("CEO"));
    assert.ok(founderRank("Owner") > founderRank("President"));
  });
});

describe("decideDeparture", () => {
  const c = { title: "Controller", linkedin_url: "https://www.linkedin.com/in/x" };
  const doms = ["acme.com", "acmeshop.co"];
  it("same domain is still_here", () => assert.equal(decideDeparture(c, { company_domain: "acme.com", current_employer: "Acme" }, doms, "Acme"), "still_here"));
  it("subdomain relation is still_here", () => {
    assert.equal(decideDeparture(c, { company_domain: "shop.acme.com" }, doms, "Acme"), "still_here");
    assert.equal(decideDeparture(c, { current_employer_website: "https://www.acme.com/" }, ["shop.acme.com"], "Acme"), "still_here");
  });
  it("different domain but same employer name is still_here", () => assert.equal(decideDeparture(c, { company_domain: "acmebrands.io", current_employer: "Acme Brands Inc." }, doms, "Acme Brands"), "still_here"));
  it("different company is left", () => assert.equal(decideDeparture(c, { company_domain: "globex.com", current_employer: "Globex Corporation" }, doms, "Acme Brands"), "left"));
  it("null or no-employer result is unknown", () => {
    assert.equal(decideDeparture(c, null, doms, "Acme"), "unknown");
    assert.equal(decideDeparture(c, {}, doms, "Acme"), "unknown");
    assert.equal(decideDeparture(c, { current_employer: "Globex" }, doms, "Acme"), "unknown");
  });
});
