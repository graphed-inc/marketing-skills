import "./setup";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { classifyUrl, journeyEvents, parseReport } from "../src/tam/factors";
import { noiseReason, saasSignals, storefrontSignals } from "../src/tam/factors-gate";

// URL shapes from the 2026-09-27 → 2026-11-02 Factors feed.
describe("classifyUrl", () => {
  const cls = (u: string) => classifyUrl(u).pageClass;
  it("splits website, app and internal traffic", () => {
    assert.equal(classifyUrl("ourco.example/pricing").surface, "web");
    assert.equal(classifyUrl("www.ourco.example/").surface, "web");
    assert.equal(classifyUrl("app.ourco.example/warehouse").surface, "app");
    assert.equal(classifyUrl("dev.ourco.example/onboarding").surface, "internal");
    assert.equal(classifyUrl("localhost:3000/x").surface, "internal");
    assert.equal(classifyUrl("forms.formhost.example/s/abc").surface, "other");
  });
  it("classifies high-intent pages and keeps paid landing pages apart", () => {
    assert.equal(cls("ourco.example/pricing?utm_source=x"), "pricing");
    assert.equal(cls("ourco.example/book-a-demo"), "demo");
    assert.equal(cls("www.ourco.example/thankyou"), "demo");
    assert.equal(cls("www.ourco.example/compare/rivalco"), "compare");
    assert.equal(cls("ourco.example/ads/price-comparison"), "compare_ad");
    assert.equal(cls("ourco.example/ads/pricing-saas"), "compare_ad");
    assert.equal(cls("ourco.example/ads/spring-offer"), "ads_lp");
    assert.equal(cls("app.ourco.example/onboarding/step-2"), "app"); // product usage, never website intent
    assert.equal(cls("app.ourco.example/connections"), "app");
  });
  it("treats app-style paths as the app on any of our hosts", () => {
    assert.equal(classifyUrl("ourco.example/onboarding").surface, "app");
    assert.equal(classifyUrl("www.ourco.example/dashboard/123").surface, "app");
    assert.equal(classifyUrl("ourco.example/attribution-checker").surface, "web");
    assert.equal(classifyUrl("ourco.example/customers").surface, "web");
    assert.equal(classifyUrl("ourco.example/product/seo-agent").surface, "web");
  });
  it("strips locale prefixes and query strings", () => {
    assert.equal(cls("ourco.example/en-gb/roas-calculator"), "tools");
    assert.equal(cls("ourco.example/es-419"), "home");
    assert.equal(classifyUrl("ourco.example/pricing?x=1#y").path, "ourco.example/pricing");
  });
});

describe("noiseReason", () => {
  it("drops schools, government, ISPs, competitors and foreign TLDs", () => {
    for (const d of ["statecollege.edu", "va.gov", "riverdaleschools.org", "comcast.net", "rivalco.example", "x.k12.ca.us", "ox.ac.uk", "tenant.onmicrosoft.com"]) assert.ok(noiseReason(d), d);
  });
  it("keeps commercial domains in any country (2026-11-04: no HQ-country rule)", () => {
    for (const d of ["acmepets.com", "acmeledger.io", "brand.co", "tool.ai", "shop.ca", "acme.co.uk", "acme.de"]) assert.equal(noiseReason(d), null, d);
  });
});

describe("saasSignals", () => {
  it("recognises a software homepage", () => {
    const html = `<a href="/pricing">Pricing</a><a href="https://app.acme.io/login">Log in</a><button>Start free trial</button> The platform for finance teams, with integrations and an API.`;
    assert.equal(saasSignals(html, "acme.io").isSaas, true);
  });
  it("rejects a storefront and a brochure site", () => {
    assert.equal(saasSignals(`<script src="https://cdn.shopify.com/x.js"></script><button>Add to cart</button><a href="/pricing">Pricing</a> Log in`, "brand.com").isSaas, false);
    assert.equal(saasSignals(`<h1>Smith & Co CPAs</h1><a href="/contact">Contact us</a>`, "smithco.example").isSaas, false);
  });
});

describe("journeyEvents", () => {
  it("keeps sessions, page views and forms; hashes visitors; never stores emails", () => {
    const events = journeyEvents("acme.com", [
      {
        user_id: "jane@acme.com",
        is_anonymous: false,
        user_activities: [
          { event_id: "e1", event_name: "$session", event_type: 3, display_name: "Website Session", timestamp: 1793298300, properties: { $channel: "Paid Search", $initial_page_url: "ourco.example/ads/spring-offer", $session_spent_time: 16.47, $page_count: 2 } },
          { event_id: "e2", event_name: "ourco.example/pricing", event_type: 1, display_name: "Page View", timestamp: 1793298310, properties: { $page_url: "ourco.example/pricing", $page_spent_time: 30 } },
          { event_id: "e3", event_name: "$form_submitted", event_type: 1, display_name: "Form submitted", timestamp: 1793298400, properties: { $page_url: "ourco.example/book-a-demo", $email: "jane@acme.com" } },
          { event_id: "e4", event_name: "$linkedin_viewed_ad", event_type: 2, display_name: "Linkedin Paid Impressions", timestamp: 1793298000, properties: {} },
        ],
      },
    ]);
    assert.deepEqual(events.map((e) => e.kind), ["session", "pageview", "form"]);
    assert.equal(events[1].page_class, "pricing");
    assert.equal(events[0].channel, "Paid Search");
    assert.equal(events[0].known_visitor, true);
    assert.match(String(events[0].visitor), /^[0-9a-f]{16}$/);
    assert.ok(!JSON.stringify(events).includes("jane@"));
  });
});

describe("parseReport", () => {
  it("unwraps the MCP tool result", () => {
    const inner = { from: 1, to: 2, results: { result_group: [{ headers: ["a"], rows: [[1]] }] } };
    assert.equal(parseReport(JSON.stringify({ result: JSON.stringify(inner) })).groups.length, 1);
    assert.throws(() => parseReport(JSON.stringify({ result: "{}" })));
  });
});

describe("storefrontSignals", () => {
  it("needs cart/checkout/shop markers, not just a commerce plugin", () => {
    assert.equal(storefrontSignals(`<a href="/cart">Cart</a><button>Add to cart</button>`), true);
    assert.equal(storefrontSignals(`<a href="https://brand.com/collections/all">Shop</a>`), false); // a shop link alone is not a store
    assert.equal(storefrontSignals(`<link href="/wp-content/plugins/woocommerce/style.css"><a href="/apply">Apply for a mortgage</a>`), false);
  });
});

import { filterJourneyDomains, journeyJunkReason } from "../src/tam/factors-lists";
describe("journey junk filter", () => {
  it("rejects the domains that wasted calls on 2026-11-11", () => {
    for (const d of ["email.msn.com", "aol.comitem", "apicheck-abc123.now.sh", "tenant.onmicrosoft.com", "x.vercel.app", "mx.aol.com", "1.2.3.4", "not a domain", "foo", "-bad.com"]) {
      assert.ok(journeyJunkReason(d), d);
    }
  });
  it("keeps real company domains, including real long TLDs", () => {
    for (const d of ["acme.com", "shop.brand.co.uk", "foo.company", "bar.network", "xn--bcher-kva.example", "brand.io"]) {
      assert.equal(journeyJunkReason(d), null, d);
    }
  });
  it("keeps priority order of what remains", () => {
    const r = filterJourneyDomains(["b.com", "x.now.sh", "a.com", "gmail.com", "c.com"]);
    assert.deepEqual(r.kept, ["b.com", "a.com", "c.com"]);
    assert.equal(r.dropped.length, 2);
  });
});
