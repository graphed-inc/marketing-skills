import type { AppTools } from "@graphed/cloud-sdk";
import { expect, it, vi } from "vitest";
import {
  preferredGa4Property,
  readGa4,
  readSearchConsole,
  joinPages,
} from "../warehouse.js";

it("binds the GA4 property and date range and aggregates sources and landing paths", async () => {
  const query = vi
    .fn<AppTools["warehouse"]["query"]>()
    .mockResolvedValueOnce({
      columns: [],
      rows: [
        { database: "ga4", name: "properties" },
        {
          database: "ga4",
          name: "traffic_acquisition_session_source_medium_report",
        },
        { database: "ga4", name: "landing_page_daily_session_source_medium" },
        { database: "bad`identifier", name: "properties" },
      ],
    })
    .mockResolvedValueOnce({
      columns: [],
      rows: [{ name: "properties/42", display_name: "North (north.example)" }],
    })
    .mockResolvedValueOnce({
      columns: [],
      rows: [{ source: "chatgpt.com", sessions: 12 }],
    })
    .mockResolvedValueOnce({
      columns: [],
      rows: [
        {
          page: "https://north.example/blog/?a=b",
          source: "chatgpt.com / referral",
          sessions: 12,
        },
      ],
    });
  await expect(
    readGa4({ query }, "north.example", 28, "auto"),
  ).resolves.toMatchObject({
    connected: true,
    sources: [{ id: "chatgpt", sessions: 12 }],
    landing: [{ path: "/blog", sessions: 12 }],
  });
  expect(query.mock.calls[2]?.[0]).toMatchObject({
    sql: expect.stringContaining("session_source"),
    params: expect.objectContaining({ property: "properties/42", days: 28 }),
  });
});
it("filters GSC question queries and binds the selected property's latest date", async () => {
  const query = vi
    .fn<AppTools["warehouse"]["query"]>()
    .mockResolvedValueOnce({
      columns: [],
      rows: [
        { database: "gsc", name: "keyword_site_report_by_site" },
        { database: "gsc", name: "site_report_by_page" },
        { database: "gsc", name: "keyword_page_report" },
      ],
    })
    .mockResolvedValueOnce({
      columns: [],
      rows: [{ site: "sc-domain:north.example", last: "2026-12-08" }],
    })
    .mockResolvedValueOnce({
      columns: [],
      rows: [
        { query: "how to choose a reporting tool", clicks: 2, impressions: 20 },
      ],
    })
    .mockResolvedValueOnce({
      columns: [],
      rows: [
        { page: "https://north.example/blog", clicks: 5, impressions: 40 },
      ],
    });
  await expect(
    readSearchConsole({ query }, "north.example", 28, "auto"),
  ).resolves.toMatchObject({
    connected: true,
    questions: [{ query: "how to choose a reporting tool", clicks: 2 }],
    pages: [{ path: "/blog", clicks: 5 }],
  });
  expect(query.mock.calls[2]?.[0]).toMatchObject({
    sql: expect.stringContaining("match("),
    params: expect.objectContaining({
      site: "sc-domain:north.example",
      through: "2026-12-08",
      days: 28,
    }),
  });
  // GSC site_report_by_page has no page column; keyword_page_report does.
  expect(query.mock.calls[3]?.[0].sql).toContain(".keyword_page_report ");
});
it("reports pages unavailable when GSC has only site_report_by_page", async () => {
  const query = vi.fn<AppTools["warehouse"]["query"]>(async ({ sql }) => {
    const columns: string[] = [];
    if (sql.includes("system.tables"))
      return {
        columns,
        rows: ["keyword_site_report_by_site", "site_report_by_page"].map(
          (name) => ({ database: "gsc", name }),
        ),
      };
    if (sql.includes("GROUP BY site"))
      return {
        columns,
        rows: [{ site: "sc-domain:north.example", last: "2026-12-08" }],
      };
    return { columns, rows: [] };
  });
  await expect(
    readSearchConsole({ query }, "north.example", 28, "auto"),
  ).resolves.toMatchObject({ connected: true, pagesAvailable: false });
  for (const [{ sql }] of query.mock.calls)
    expect(sql).not.toContain("site_report_by_page WHERE");
});
it("joins landing pages, GSC clicks, and citations by normalized path", () => {
  expect(
    joinPages(
      [{ url: "https://north.example/blog/", answers: 2 }],
      [{ path: "/blog", sessions: 12, by: { chatgpt: 12 } }],
      [{ path: "/blog", clicks: 5, impressions: 40 }],
    ),
  ).toMatchObject([
    { path: "/blog", cited: 2, aiSessions: 12, googleClicks: 5 },
  ]);
});

it("binds only strings to %(name)s placeholders", async () => {
  const query = vi.fn<AppTools["warehouse"]["query"]>(async ({ sql }) => {
    const columns: string[] = [];
    if (sql.includes("system.tables"))
      return {
        columns,
        rows: [
          "properties",
          "traffic_acquisition_session_source_medium_report",
          "landing_page_daily_session_source_medium",
          "keyword_site_report_by_site",
          "site_report_by_page",
        ].map((name) => ({ database: "src", name })),
      };
    if (sql.includes("display_name"))
      return {
        columns,
        rows: [{ name: "properties/42", display_name: "north.example" }],
      };
    if (sql.includes("GROUP BY site"))
      return {
        columns,
        rows: [{ site: "sc-domain:north.example", last: "2026-12-10" }],
      };
    return { columns, rows: [] };
  });
  await readGa4({ query }, "north.example", 28, "auto");
  await readSearchConsole({ query }, "north.example", 28, "auto");
  // The platform binds every %(name)s placeholder as a ClickHouse String.
  for (const [{ sql, params }] of query.mock.calls)
    for (const [, name] of sql.matchAll(/%\((\w+)\)s/g))
      expect(typeof params?.[name ?? ""], `${name} in ${sql}`).toBe("string");
});

const ga4Property = {
  property: "properties/42",
  label: "2 Cup Loam",
  schema: "`ga4_d4e5f6`",
  available: new Set([
    "properties",
    "traffic_acquisition_session_source_medium_report",
  ]),
};
const richerGa4Property = {
  ...ga4Property,
  schema: "`ga4_a1b2c3`",
  available: new Set([
    ...ga4Property.available,
    "landing_page_daily_session_source_medium",
  ]),
};
const otherGa4Property = { ...ga4Property, property: "properties/43" };

it("matches a compacted GA4 name to the first domain label and picks the most complete schema", () => {
  expect(
    preferredGa4Property([ga4Property, richerGa4Property], "2cuploam.example"),
  ).toBe(richerGa4Property);
});

it("matches a GA4 label to a compacted brand name when the domain differs", () => {
  expect(
    preferredGa4Property(
      [ga4Property],
      "pottingshed.example",
      "auto",
      "2-Cup Loam",
    ),
  ).toBe(ga4Property);
});

it("prioritizes a hostname match over a compact name match", () => {
  const hostname = { ...otherGa4Property, label: "Shop (2cuploam.example)" };
  expect(
    preferredGa4Property([ga4Property, hostname], "2cuploam.example"),
  ).toBe(hostname);
});

it("uses a more complete schema for the same property when only one copy has the hostname", () => {
  const hostname = { ...ga4Property, label: "Shop (2cuploam.example)" };
  expect(
    preferredGa4Property([hostname, richerGa4Property], "2cuploam.example"),
  ).toBe(richerGa4Property);
});

it("leaves multiple distinct properties with matching names ambiguous", () => {
  expect(
    preferredGa4Property(
      [ga4Property, richerGa4Property, otherGa4Property],
      "2cuploam.example",
    ),
  ).toBeUndefined();
});

it("leaves multiple distinct hostname matches ambiguous even with a compact name match", () => {
  const hostname = { ...ga4Property, label: "Shop (2cuploam.example)" };
  const otherHostname = {
    ...otherGa4Property,
    label: "Other shop (2cuploam.example)",
  };
  expect(
    preferredGa4Property(
      [hostname, otherHostname, ga4Property],
      "2cuploam.example",
    ),
  ).toBeUndefined();
});

it("selects the most complete schema for an explicitly chosen property", () => {
  expect(
    preferredGa4Property(
      [ga4Property, richerGa4Property, otherGa4Property],
      "example.com",
      "properties/42",
    ),
  ).toBe(richerGa4Property);
});

it("merges GSC pages that normalize to the same path", async () => {
  const query = vi.fn<AppTools["warehouse"]["query"]>(async ({ sql }) => {
    const columns: string[] = [];
    if (sql.includes("system.tables"))
      return {
        columns,
        rows: ["keyword_site_report_by_site", "keyword_page_report"].map(
          (name) => ({ database: "gsc", name }),
        ),
      };
    if (sql.includes("GROUP BY site"))
      return {
        columns,
        rows: [{ site: "sc-domain:north.example", last: "2026-12-08" }],
      };
    if (sql.includes("GROUP BY page"))
      return {
        columns,
        rows: [
          { page: "https://north.example/", clicks: 9, impressions: 227 },
          { page: "https://north.example", clicks: 0, impressions: 1 },
        ],
      };
    return { columns, rows: [] };
  });
  const { pages } = await readSearchConsole(
    { query },
    "north.example",
    28,
    "auto",
  );
  expect(pages).toEqual([{ path: "/", clicks: 9, impressions: 228 }]);
});
