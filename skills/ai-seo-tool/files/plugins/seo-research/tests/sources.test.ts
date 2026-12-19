import type { AppTools, WarehouseRow } from "@graphed/cloud-sdk";
import { expect, it, vi } from "vitest";
import { preferredGa4Property, readGa4 } from "../ga4.js";
import { topQueries } from "../search-console.js";

const gsc = {
  query: vi.fn<AppTools["warehouse"]["query"]>(async ({ sql, params }) => {
    const columns: string[] = [];
    if (sql.includes("system.tables"))
      return { columns, rows: [{ database: "gsc" }] };
    if (sql.includes("GROUP BY site"))
      return {
        columns,
        rows: ["sc-domain:example.com", "sc-domain:other.com"].map((site) => ({
          site,
          last: "2026-12-10",
        })),
      };
    const matches =
      sql.includes("multiSearchAny") &&
      Array.isArray(params?.brandTerms) &&
      params.brandTerms.includes("north star");
    return {
      columns,
      rows: matches
        ? [{ query: "coffee beans" }]
        : [{ query: "north star coffee" }, { query: "coffee beans" }],
    };
  }),
};

it("excludes case-insensitive brand terms before the query limit", async () => {
  const opts = { domain: "example.com", brandTerms: ["North Star"] };
  const result = await topQueries(gsc, opts);
  expect(result.data.map(({ query }) => query)).toEqual(["coffee beans"]);
  expect(gsc.query.mock.lastCall?.[0].sql).toMatch(
    /AND NOT multiSearchAny.*LIMIT/s,
  );
});

it("disconnects stale overrides even when the right site exists", async () => {
  gsc.query.mockClear();
  const opts = { domain: "example.com", gscSite: "sc-domain:other.com" };
  expect(await topQueries(gsc, opts)).toMatchObject({
    connected: false,
    site: null,
  });
  expect(gsc.query).not.toHaveBeenCalled();
});

it("uses a matching Search Console site and honors None", async () => {
  const opts = { domain: "example.com", gscSite: "sc-domain:example.com" };
  expect((await topQueries(gsc, opts)).site).toBe(opts.gscSite);
  expect((await topQueries(gsc, { ...opts, gscSite: null })).connected).toBe(
    false,
  );
});

it("uses the chosen GA4 property even without a domain match", async () => {
  const warehouse: AppTools["warehouse"] = {
    async query({ sql, params }) {
      const columns: string[] = [];
      if (sql.includes("system.tables"))
        return {
          columns,
          rows: ["properties", "page_engagement_report"].map((name) => ({
            database: "ga4",
            name,
          })),
        };
      if (sql.includes("display_name"))
        return {
          columns,
          rows: [{ name: "properties/44", display_name: "Retail" }],
        };
      expect(params?.property).toBe("properties/44");
      return { columns, rows: [] };
    },
  };
  expect(
    await readGa4(warehouse, "example.com", 28, "properties/44"),
  ).toMatchObject({
    connected: true,
    hasData: false,
    property: "properties/44",
  });
});

// The platform binds every %(name)s placeholder as a ClickHouse String, so a
// number there breaks arithmetic (toIntervalDay('28' * 1)) and LIMIT.
function expectStringPlaceholders(
  calls: Parameters<AppTools["warehouse"]["query"]>[0][],
) {
  for (const { sql, params } of calls)
    for (const [, name] of sql.matchAll(/%\((\w+)\)s/g))
      expect(typeof params?.[name ?? ""], `${name} in ${sql}`).toBe("string");
}

function ga4Warehouse(tables: string[]) {
  return {
    query: vi.fn<AppTools["warehouse"]["query"]>(async ({ sql }) => {
      const columns: string[] = [];
      if (sql.includes("system.tables"))
        return {
          columns,
          rows: tables
            .filter((name) => sql.includes(`'${name}'`))
            .map((name) => ({ database: "ga4", name })),
        };
      if (sql.includes("display_name"))
        return {
          columns,
          rows: [{ name: "properties/44", display_name: "example.com" }],
        };
      if (sql.includes("pages_path_report"))
        return {
          columns,
          rows: [
            { page_path: "/pricing", keyEvents: 0, revenue: 0, views: 40 },
          ],
        };
      if (
        sql.includes(
          ".traffic_acquisition_session_default_channel_grouping_report",
        )
      ) {
        expect(sql).toContain("session_default_channel_grouping AS channel");
        return {
          columns,
          rows: [
            { channel: "Organic Search", sessions: "360", engaged: "300" },
            { channel: "Direct", sessions: "140", engaged: "60" },
          ],
        };
      }
      if (sql.includes(".traffic_acquisition_session_source_medium_report")) {
        expect(sql).toContain("session_source,");
        expect(sql).toContain("session_medium,");
        return {
          columns,
          rows: [
            { source: "google / organic", sessions: "350", engaged: "290" },
            { source: "(direct) / (none)", sessions: "140", engaged: "60" },
          ],
        };
      }
      return { columns, rows: [] };
    }),
  };
}

it("binds only strings to %(name)s placeholders", async () => {
  await topQueries(gsc, { domain: "example.com", days: 28, limit: 50 });
  expectStringPlaceholders(gsc.query.mock.calls.map(([call]) => call));
  const warehouse = ga4Warehouse([
    "properties",
    "page_engagement_report",
    "pages_path_report",
    "landing_page_daily_session_source_medium",
  ]);
  await readGa4(warehouse, "example.com", 28, "auto");
  expectStringPlaceholders(warehouse.query.mock.calls.map(([call]) => call));
});

it("detects GA4 properties that sync only the standard pages report", async () => {
  const warehouse = ga4Warehouse(["properties", "pages_path_report"]);
  expect(await readGa4(warehouse, "example.com", 28, "auto")).toMatchObject({
    connected: true,
    hasData: true,
    property: "properties/44",
    sessions: 0,
    keyEvents: 0,
    revenue: 0,
    pages: [{ page: "/pricing", views: 40, engagementRate: null }],
    unavailable: ["sessions", "engaged", "organicSessions"],
  });
});

it("says which session totals its synced reports cannot give", async () => {
  const unavailable = async (tables: string[], rows: WarehouseRow[] = []) => {
    const standard = ga4Warehouse(["properties", ...tables]);
    const result = await readGa4(
      {
        query: async (input) =>
          input.sql.includes(".landing_page_daily") ||
          input.sql.includes(".page_engagement_report")
            ? { columns: [], rows }
            : standard.query(input),
      },
      "example.com",
      28,
    );
    return result.connected ? result.unavailable : undefined;
  };
  expect(
    await unavailable([
      "traffic_acquisition_session_default_channel_grouping_report",
    ]),
  ).toEqual([]);
  // Older syncs name each source but not engagement.
  expect(
    await unavailable(
      ["landing_page_daily_session_source_medium"],
      [{ source: "(direct) / (none)", sessions: 4 }],
    ),
  ).toEqual(["engaged"]);
  // Page engagement has no channel, so organic sessions are unknown.
  expect(
    await unavailable(
      ["page_engagement_report"],
      [{ page_path: "/", sessions: 0, engaged: 0 }],
    ),
  ).toEqual(["organicSessions"]);
});

it("combines page metrics with session acquisition when custom reports are absent", async () => {
  const standard = ga4Warehouse([
    "properties",
    "pages_path_report",
    "pages_title_and_screen_class_report",
    "content_group_report",
    "traffic_acquisition_session_default_channel_grouping_report",
    "traffic_acquisition_session_source_medium_report",
  ]);
  const warehouse: AppTools["warehouse"] = {
    async query(input) {
      const { sql, params } = input;
      const columns: string[] = [];
      if (sql.includes("system.tables")) return standard.query(input);
      if (sql.includes(".properties"))
        return {
          columns,
          rows: [{ name: "properties/123456789", display_name: "2 Cup Loam" }],
        };
      expect(sql).toContain("WHERE property = %(property)s AND date >");
      expect(params).toEqual({ property: "properties/123456789", days: 30 });
      if (sql.includes(".pages_path_report")) {
        expect(sql).toContain("sum(total_users) AS users");
        expect(sql).toContain(
          "sum(user_engagement_duration) AS engagementDuration",
        );
        return {
          columns,
          rows: [
            {
              page_path: "/checkout/thanks",
              views: "9",
              users: "0",
              engagementDuration: "0",
              revenue: "480.25",
              keyEvents: "7",
            },
            {
              page_path: "/",
              views: "640",
              users: "300",
              engagementDuration: "6150",
              revenue: 0,
              keyEvents: 0,
            },
            { page_path: "/guides", views: "4", users: "3", engagementDuration: null },
          ],
        };
      }
      return standard.query(input);
    },
  };
  expect(
    await readGa4(warehouse, "2cuploam.example", 30, "properties/123456789"),
  ).toMatchObject({
    connected: true,
    hasPageSessions: false,
    sessions: 500,
    engaged: 360,
    organicSessions: 360,
    sources: [
      { source: "google / organic", sessions: 350 },
      { source: "(direct) / (none)", sessions: 140 },
    ],
    revenue: 480.25,
    keyEvents: 7,
    pages: [
      { page: "/", views: 640, users: 300, avgEngagementSeconds: 20.5 },
      {
        page: "/checkout/thanks",
        views: 9,
        users: 0,
        avgEngagementSeconds: null,
        keyEvents: 7,
        revenue: 480.25,
      },
      // A missing engagement time is unknown, not zero seconds.
      { page: "/guides", users: 3, avgEngagementSeconds: null },
    ],
  });
});

it("keeps synced page engagement, including measured zeros, alongside pages with only views", async () => {
  const standard = ga4Warehouse([
    "properties",
    "pages_path_report",
    "page_engagement_report",
  ]);
  const warehouse: AppTools["warehouse"] = {
    async query(input) {
      if (!input.sql.includes(".page_engagement_report"))
        return standard.query(input);
      return {
        columns: ["page_path", "sessions", "engaged"],
        rows: [
          { page_path: "/", sessions: "20", engaged: "15" },
          { page_path: "/about", sessions: "0", engaged: "0" },
          { page_path: "/blog", sessions: "12", engaged: null },
        ],
      };
    },
  };
  expect(await readGa4(warehouse, "example.com", 30)).toMatchObject({
    hasPageSessions: true,
    pages: [
      { page: "/", sessions: 20, engaged: 15, engagementRate: 0.75 },
      { page: "/blog", sessions: 12, engaged: null, engagementRate: null },
      { page: "/pricing", views: 40, sessions: null, engaged: null },
      { page: "/about", sessions: 0, engaged: 0, engagementRate: null },
    ],
  });
});

it("uses the source and medium breakdown when the channel report is absent", async () => {
  const warehouse = ga4Warehouse([
    "properties",
    "traffic_acquisition_session_source_medium_report",
  ]);
  expect(await readGa4(warehouse, "example.com", 30)).toMatchObject({
    connected: true,
    hasData: true,
    sessions: 490,
    engaged: 350,
    organicSessions: 350,
    pages: [],
  });
});

const ga4Property = {
  property: "properties/42",
  label: "2 Cup Loam",
  schema: "`ga4_d4e5f6`",
  available: new Set(["properties", "pages_path_report"]),
};
const richerGa4Property = {
  ...ga4Property,
  schema: "`ga4_a1b2c3`",
  available: new Set([
    ...ga4Property.available,
    "page_engagement_report",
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
    preferredGa4Property([ga4Property], "pottingshed.example", "auto", [
      "2-Cup Loam",
    ]),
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
