import { expect, it } from "vitest";
import { runFormula } from "../formula.js";
import { bodyForPreset, sourceById } from "../presets.js";
import {
  display,
  deps,
  getPath,
  parseCsv,
  render,
  renderDeep,
  renameTokens,
  resolveToken,
  toCsv,
  type RowContext,
} from "../template-shared.js";
import { dependencyOrder, inputHash } from "../plan.js";
import { estimateColumns, estimateLead } from "../estimate.js";
import { nextSetupStep } from "../setup-shared.js";
import { company, domain, email, firstLine, rowContext } from "./examples.js";

const names = ["Company", "Enrich Company", "Enrich Company 2", "First name"];
const ctx: RowContext = new Map([
  ["Company", { display: "Acme", value: null }],
  [
    "Enrich Company",
    {
      display: "x",
      value: { organization: { name: "Acme Inc", tags: ["a", "b"] } },
    },
  ],
]);

it("renders nested templates with longest column matches and raw JSON paths", () => {
  expect(resolveToken("Enrich Company.organization.name", names)).toEqual({
    name: "Enrich Company",
    path: "organization.name",
  });
  expect(resolveToken("Enrich Company 2", names)?.path).toBe("");
  expect(resolveToken("Nope", names)).toBeNull();
  expect(
    deps(
      { a: "{{Company}} and {{Enrich Company.x}}", b: ["{{First name}}"] },
      names,
    ).sort(),
  ).toEqual(["Company", "Enrich Company", "First name"]);
  expect(getPath({ a: { b: [{ c: 1 }] } }, "a.b.0.c")).toBe(1);
  expect(getPath({ a: { b: [{ c: 1 }] } }, "a.b[0].c")).toBe(1);
  expect(
    render("Hi {{Company}} / {{Enrich Company.organization.name}}", ctx),
  ).toBe("Hi Acme / Acme Inc");
  const missing: string[] = [];
  render("{{First name}}", new Map([["First name", { display: "" }]]), missing);
  expect(missing).toEqual(["First name"]);
  expect(
    renderDeep(
      {
        q: "{{Company}} ceo",
        tags: "{{Enrich Company.organization.tags}}",
        empty: "{{Nope}}",
      },
      ctx,
    ),
  ).toEqual({ q: "Acme ceo", tags: ["a", "b"] });
  expect(display({ a: 1, b: "x" })).toBe("a: 1 · b: x");
  expect(display(["a", "b"])).toBe("a, b");
  expect(
    renameTokens(
      { e: "{{Enrich Company.organization.name}} {{Enrich Company 2}}" },
      "Enrich Company",
      "Org",
      names,
    ),
  ).toEqual({ e: "{{Org.organization.name}} {{Enrich Company 2}}" });
});

it("round-trips CSV quotes, commas and multiline fields", () => {
  expect(parseCsv('a,b\n1,"x, ""y"""\n\n2,\r\n')).toEqual([
    ["a", "b"],
    ["1", 'x, "y"'],
    ["2", ""],
  ]);
  expect(toCsv([["a", "b,c"]])).toBe('a,"b,c"\n');
  expect(parseCsv(toCsv([["two\nlines", 'embedded"quote']]))).toEqual([
    ["two\nlines", 'embedded"quote'],
  ]);
});

it("interprets formulas without access to globals or constructors", () => {
  expect(runFormula("domainOf({{Company}} + '.com/x')", ctx)).toBe("acme.com");
  expect(
    runFormula("{{Enrich Company.organization.name}}.toUpperCase()", ctx),
  ).toBe("ACME INC");
  expect(
    runFormula('{{Company}} === "Acme" ? upper({{Company}}) : ""', ctx),
  ).toBe("ACME");
  expect(runFormula("num('10') * .5", ctx)).toBe(5);
  expect(runFormula(".25 + .25", ctx)).toBe(0.5);
  expect(runFormula('empty({{Nope}}) ? "yes" : "no"', ctx)).toBe("yes");
  for (const expression of [
    "while(true){}",
    "process.env.DATABASE_URL",
    "{{Company}}.constructor",
    'constructor.constructor("return process")()',
    "toString()",
  ])
    expect(() => runFormula(expression, ctx)).toThrow();
});

it("ports the vendor-specific preset and lead source bodies", () => {
  expect(
    bodyForPreset("getleads_linkedin_email", {
      linkedinUrl: "https://example.test/liu",
    }),
  ).toEqual({ items: [{ linkedinUrl: "https://example.test/liu" }] });
  expect(bodyForPreset("google_search", { q: "Acme", num: "7" })).toEqual({
    q: "Acme",
    num: 7,
  });
  expect(bodyForPreset("scrape_page", { url: "example.test" })).toEqual({
    url: "https://example.test",
    includeMarkdown: false,
  });
  expect(
    sourceById.getleads_people.body({
      domains: "acme.test, beta.test",
      jobTitles: "CEO",
      limit: "10",
    }),
  ).toEqual({
    limit: 10,
    filters: { domains: ["acme.test", "beta.test"] },
    jobTitles: ["CEO"],
  });
  expect(
    sourceById.apollo_people.body({
      perPage: "200",
      employeeRanges: "11, 50; 51, 200",
    }),
  ).toEqual({ perPage: 100, page: 1, employeeRanges: ["11,50", "51,200"] });
  expect(
    sourceById.google_maps.body({
      search: "dentist",
      locationQuery: "Austin",
      max: "3",
    }),
  ).toMatchObject({
    searchStringsArray: ["dentist"],
    maxCrawledPlacesPerSearch: 3,
    language: "en",
    skipClosedPlaces: true,
  });
});

it("runs dependencies left to right and detects only relevant input changes", () => {
  expect(
    dependencyOrder([domain, company, email], [company.id, email.id]).map(
      ({ id }) => id,
    ),
  ).toEqual([domain.id, company.id, email.id]);
  expect(inputHash(company, rowContext("acme.test", "one"))).toBe(
    inputHash(company, rowContext("acme.test", "two")),
  );
  expect(inputHash(company, rowContext("acme.test"))).not.toBe(
    inputHash(company, rowContext("beta.test")),
  );
});

it("estimates enrichment, waterfall expected and max, AI and lead searches", () => {
  expect(estimateColumns([company], 10).total).toMatchObject({
    credits: 9.2,
    aiCredits: 0,
    maxCredits: 9.2,
  });
  expect(estimateColumns([email], 10).total.credits).toBeCloseTo(0.46115);
  expect(estimateColumns([email], 10).total.maxCredits).toBeCloseTo(45.08115);
  expect(estimateColumns([firstLine], 10).total).toMatchObject({
    llmCalls: 10,
    aiEstimated: true,
  });
  const structured = {
    ...firstLine,
    config: {
      prompt: "Summarize the watering plan.",
      fields: ["summary", "score"],
    },
  };
  expect(estimateColumns([structured], 10)).toMatchObject({
    perRow: { credits: 0.0095, maxCredits: 0.0308 },
    total: { credits: 0.095, maxCredits: 0.308 },
  });
  expect(estimateColumns([firstLine], 10).total.aiCredits).toBeGreaterThan(0);
  expect(estimateLead("getleads_people", { limit: "10" }).total.credits).toBe(
    0.00115,
  );
  expect(
    estimateLead("google_maps", { search: "dentist, doctor", max: "5" }).total
      .maxCredits,
  ).toBeCloseTo(2.3);
});

it("advances setup through source, columns, run and done", () => {
  expect(
    ["source", "columns", "run", "done"].map((step) => nextSetupStep(step)),
  ).toEqual(["columns", "run", "done", "done"]);
  expect(() => nextSetupStep("invalid")).toThrow();
});

it("keeps 250 GetLeads matches in three requests and preserves the quoted total", async () => {
  const estimates = await import("../estimate.js");
  expect(
    estimates.leadRequest("getleads_people", { limit: "250" }),
  ).toMatchObject({
    items: 250,
    credits: 250 * 0.000115,
    pages: [
      {
        body: {
          offset: 0,
          limit: 100,
          columns: expect.arrayContaining(["first_name", "work_email"]),
        },
        items: 100,
      },
      { body: { offset: 100, limit: 100 }, items: 100 },
      { body: { offset: 200, limit: 50 }, items: 50 },
    ],
  });
});

it("requests separate compact Maps results for each search term", async () => {
  const estimates = await import("../estimate.js");
  expect(
    estimates.leadRequest("google_maps", {
      search: "dentist, orthodontist",
      max: "50",
    }),
  ).toMatchObject({
    items: 100,
    pages: [
      {
        body: {
          searchStringsArray: ["dentist"],
          maxReviews: 0,
          maxImages: 0,
          scrapePlaceDetailPage: false,
        },
        items: 50,
      },
      {
        body: {
          searchStringsArray: ["orthodontist"],
          maxReviews: 0,
          maxImages: 0,
          scrapePlaceDetailPage: false,
        },
        items: 50,
      },
    ],
  });
});

it("limits Serper to its supported result count and disables duplicate scrape markup", () => {
  expect(
    bodyForPreset("google_search", { q: "example", num: "10000" }),
  ).toEqual({ q: "example", num: 100 });
  expect(bodyForPreset("scrape_page", { url: "example.test" })).toMatchObject({
    includeMarkdown: false,
  });
});

it("makes the domain rank overview's default 100-market page explicit", () => {
  expect(bodyForPreset("seo_overview", { target: "example.test" })).toEqual({
    target: "example.test",
    limit: 100,
    offset: 0,
  });
});
