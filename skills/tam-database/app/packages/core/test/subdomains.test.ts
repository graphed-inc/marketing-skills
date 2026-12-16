import "./setup";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { classifySubdomain, isCommonPrefix, splitDomain, type SubdomainSide } from "../src/tam/subdomains";

const side = (domain: string, o: Partial<SubdomainSide> = {}): SubdomainSide => ({ domain, segment: "ecommerce", name: null, crmCompanyId: null, revenueUsd: null, ...o });

describe("splitDomain", () => {
  it("finds the registrable domain, including multi-part ccTLDs", () => {
    assert.deepEqual(splitDomain("shop.brand.com"), { domain: "shop.brand.com", root: "brand.com", prefix: ["shop"], isSubdomain: true });
    assert.equal(splitDomain("brand.co.uk").isSubdomain, false);
    assert.equal(splitDomain("shop.brand.co.uk").root, "brand.co.uk");
    assert.equal(splitDomain("brand.com").isSubdomain, false);
    assert.equal(splitDomain("a.b.brand.com").root, "brand.com");
  });
  it("knows common prefixes", () => {
    for (const p of ["shop", "us", "wholesale", "en-us", "shop-us", "de", "stage"]) assert.ok(isCommonPrefix([p]), p);
    for (const p of ["janes-bakery", "acme", "tenant42"]) assert.ok(!isCommonPrefix([p]), p);
  });
});

describe("classifySubdomain", () => {
  it("aliases a regional/commerce subdomain of an active parent", () => {
    const r = classifySubdomain({ child: side("shop.brand.com"), parent: side("brand.com"), uncommonSiblings: 0 });
    assert.equal(r.class, "brand_alias");
  });
  it("aliases on matching name or same HubSpot company even with an odd prefix", () => {
    assert.equal(classifySubdomain({ child: side("merchandise-x.brand.com", { name: "Brand Inc" }), parent: side("brand.com", { name: "Brand" }), uncommonSiblings: 0 }).class, "brand_alias");
    assert.equal(classifySubdomain({ child: side("xyz.brand.com", { crmCompanyId: "9" }), parent: side("brand.com", { crmCompanyId: "9" }), uncommonSiblings: 0 }).class, "brand_alias");
  });
  it("does not alias an unrelated subdomain of a TAM parent", () => {
    assert.equal(classifySubdomain({ child: side("janes-bakery.brand.com", { name: "Janes Bakery" }), parent: side("brand.com", { name: "Brand" }), uncommonSiblings: 1 }).class, "standalone");
  });
  it("does not alias across segments", () => {
    assert.equal(classifySubdomain({ child: side("shop.brand.com", { segment: "ecommerce" }), parent: side("brand.com", { segment: "saas" }), uncommonSiblings: 0 }).class, "standalone");
  });
  it("marks platform subdomains hosted, and roots with many unrelated children", () => {
    assert.equal(classifySubdomain({ child: side("mystore.myshopify.com"), parent: null, uncommonSiblings: 0 }).class, "hosted");
    assert.equal(classifySubdomain({ child: side("acme.partnerplatform.com"), parent: side("partnerplatform.com"), uncommonSiblings: 9 }).class, "hosted");
    assert.equal(classifySubdomain({ child: side("acme.partnerplatform.com"), parent: side("partnerplatform.com"), uncommonSiblings: 8 }).class, "standalone");
  });
  it("a common-prefix child of a many-children root is not forced to hosted", () => {
    assert.equal(classifySubdomain({ child: side("shop.resaleco.example"), parent: side("resaleco.example"), uncommonSiblings: 43 }).class, "brand_alias");
  });
  it("reports institutions and leaves parentless subdomains standalone", () => {
    assert.equal(classifySubdomain({ child: side("dept.stateu.edu"), parent: side("stateu.edu"), uncommonSiblings: 0 }).class, "institution");
    assert.equal(classifySubdomain({ child: side("shop.nowhere.com"), parent: null, uncommonSiblings: 0 }).class, "standalone");
  });
  it("flags a richer child but still aliases", () => {
    const r = classifySubdomain({ child: side("store.brand.com", { revenueUsd: 5e6 }), parent: side("brand.com", { revenueUsd: null }), uncommonSiblings: 0 });
    assert.equal(r.class, "brand_alias");
    assert.equal(r.childRicher, true);
  });
});
