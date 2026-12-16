import "./setup";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { goodHubspotName, looksBadName } from "../src/tam/names";

describe("account names", () => {
  it("spots page titles, taglines and run-together domains", () => {
    assert.ok(looksBadName("Start a Business, Protect Your Family", "legalfiling.example"));
    assert.ok(looksBadName("Grills, Outdoor Kitchens, & Outdoor Living", "grillyard.example"));
    assert.ok(looksBadName("Leatherworks", "leatherworks.example"));
    assert.ok(looksBadName("Highendhome", "highendhome.example"));
    assert.ok(looksBadName("Pipewell (acq. by BigCo)", "bigco.example"));
    assert.ok(looksBadName(null, "x.example"));
    assert.ok(looksBadName("Acme | Official Store", "acme.example"));
  });
  it("leaves real names alone", () => {
    for (const [n, d] of [["Hammer-Supply", "hammersupply.example"], ["Gnome Co.", "gnomeco.example"], ["Pedalon", "onepedalon.example"], ["GrillYard", "grillyard.example"], ["Search Lantern", "searchlantern.example"]]) {
      assert.ok(!looksBadName(n, d), n);
    }
  });
  it("only takes clean HubSpot names", () => {
    assert.ok(goodHubspotName("Leather Works"));
    assert.ok(!goodHubspotName("jane@acme.example"));
    assert.ok(!goodHubspotName("acme.com"));
    assert.ok(!goodHubspotName("Acme - Shop Now"));
  });
});
