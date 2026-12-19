import type {
  AppTools,
  WarehouseRow,
  WarehouseValue,
} from "@graphed/cloud-sdk";
import { preferredSearchConsoleSite, projectSite } from "./search-site.js";
import { brandTermsFor } from "./search-console-shared.js";

export { preferredSearchConsoleSite } from "./search-site.js";
export { brandTermsFor } from "./search-console-shared.js";

type Warehouse = AppTools["warehouse"];
type Property = { database: string; site: string; last: string };
type SearchConsoleOptions = {
  domain: string;
  days?: number;
  limit?: number;
  sort?: "impressions";
  property?: Property | null;
  gscSite?: string | null;
  brandTerms?: string[];
  brand?: "non-brand" | "branded";
};
const identifier = /^[a-z0-9_]+$/i;

export async function searchConsoleSites(warehouse: Warehouse) {
  const { rows: tables } = await warehouse.query({
    sql: "SELECT database FROM system.tables WHERE name = 'keyword_site_report_by_site' ORDER BY database",
  });
  const matches = (
    await Promise.all(
      tables.flatMap(({ database }) => {
        if (typeof database !== "string" || !identifier.test(database))
          return [];
        return [
          warehouse
            .query({
              sql: `SELECT site, toString(max(date)) AS last FROM \`${database}\`.keyword_site_report_by_site GROUP BY site`,
            })
            .then(({ rows }) =>
              rows.flatMap(({ site, last }) =>
                typeof site === "string" && typeof last === "string"
                  ? [{ database, site, last }]
                  : [],
              ),
            ),
        ];
      }),
    )
  ).flat();
  return matches.sort(
    (a, b) =>
      b.last.localeCompare(a.last) ||
      a.site.localeCompare(b.site) ||
      a.database.localeCompare(b.database),
  );
}

async function findProperty(
  warehouse: Warehouse,
  options: SearchConsoleOptions,
) {
  if (!projectSite(options.domain, options.gscSite)) return;
  return preferredSearchConsoleSite(
    await searchConsoleSites(warehouse),
    options.domain,
    options.gscSite,
  );
}

function brandFilter(options: SearchConsoleOptions) {
  if (!brandTermsFor(options.domain, options.brandTerms).length)
    return options.brand === "branded" ? "AND 0" : "";
  return `AND ${options.brand === "branded" ? "" : "NOT "}multiSearchAny(lowerUTF8(query), {brandTerms:Array(String)})`;
}

function bounded(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
) {
  return value === undefined || !Number.isFinite(value)
    ? fallback
    : Math.max(min, Math.min(max, Math.trunc(value)));
}

async function read<T>(
  warehouse: Warehouse,
  options: SearchConsoleOptions,
  select: (database: string) => string,
  transform: (rows: WarehouseRow[]) => T,
  empty: T,
) {
  const property =
    options.property === undefined
      ? await findProperty(warehouse, options)
      : options.property;
  if (
    !property ||
    !preferredSearchConsoleSite([property], options.domain, options.gscSite)
  )
    return { connected: false as const, site: null, data: empty };
  const sql = select(`\`${property.database}\``);
  const { rows } = await warehouse.query({
    sql,
    params: {
      site: property.site,
      ...(sql.includes("{brandTerms:")
        ? { brandTerms: brandTermsFor(options.domain, options.brandTerms) }
        : {}),
      through: property.last,
      days: bounded(options.days, 28, 7, 180),
      limit: bounded(options.limit, 50, 1, 500),
    },
  });
  return {
    connected: true as const,
    site: property.site,
    through: property.last,
    data: transform(rows),
  };
}

const dateEnd = "toDate(%(through)s)";
const dateStart = (periods: number) =>
  `${dateEnd} - toIntervalDay({days:UInt32} * ${periods})`;
const filter = "site = %(site)s AND search_type = 'web'";
const current = `${filter} AND date > ${dateStart(1)} AND date <= ${dateEnd}`;
const metricsSql = `sum(clicks) AS clk, sum(impressions) AS impr,
  sum(position * impressions) / nullIf(sum(impressions), 0) AS pos`;

export function numeric(value: WarehouseValue | undefined) {
  if (typeof value !== "number" && typeof value !== "string") return null;
  const result = Number(value);
  return Number.isFinite(result) ? result : null;
}

function metrics(row: WarehouseRow = {}) {
  return {
    clicks: numeric(row.clk) ?? 0,
    impressions: numeric(row.impr) ?? 0,
    position: numeric(row.pos),
  };
}

function queries(rows: WarehouseRow[]) {
  return rows.flatMap((row) =>
    typeof row.query === "string" && row.query
      ? [{ query: row.query, ...metrics(row) }]
      : [],
  );
}

export function strikingDistance(rows: WarehouseRow[]) {
  return queries(rows).filter(
    ({ position }) => position !== null && position >= 8 && position <= 20,
  );
}

export function topQueries(
  warehouse: Warehouse,
  options: SearchConsoleOptions,
) {
  return read(
    warehouse,
    options,
    (db) => `SELECT query, ${metricsSql}
    FROM ${db}.keyword_site_report_by_site WHERE ${current} AND query != '' ${brandFilter(options)}
    GROUP BY query ORDER BY ${options.sort === "impressions" ? "impr DESC, clk DESC" : "clk DESC, impr DESC"}, query LIMIT {limit:UInt32}`,
    queries,
    [],
  );
}

export function topPages(warehouse: Warehouse, options: SearchConsoleOptions) {
  return read(
    warehouse,
    options,
    (db) => `SELECT page, ${metricsSql}
    FROM ${db}.keyword_page_report WHERE ${current} AND page != ''
    GROUP BY page ORDER BY clk DESC, impr DESC, page LIMIT {limit:UInt32}`,
    (rows) =>
      rows.flatMap((row) =>
        typeof row.page === "string" && row.page
          ? [{ page: row.page, ...metrics(row) }]
          : [],
      ),
    [],
  );
}

export function strikingDistanceQueries(
  warehouse: Warehouse,
  options: SearchConsoleOptions,
) {
  return read(
    warehouse,
    options,
    (db) => `SELECT query, ${metricsSql}
    FROM ${db}.keyword_site_report_by_site WHERE ${current} AND query != '' ${brandFilter(options)}
    GROUP BY query HAVING pos >= 8 AND pos <= 20 ORDER BY impr DESC, query LIMIT {limit:UInt32}`,
    strikingDistance,
    [],
  );
}

// Count observed web dates, not the span between the first and last row.
// An absent day may be quiet or missing. Neither supports a reliable delta.
function comparisonCoverage(
  options: SearchConsoleOptions,
  current: number | null,
  previous: number | null,
) {
  const days = bounded(options.days, 28, 7, 180);
  return {
    days,
    current,
    previous,
    complete: current === days && previous === days,
  };
}

export function periodComparison(
  warehouse: Warehouse,
  options: SearchConsoleOptions,
) {
  function compare(rows: WarehouseRow[]) {
    const now = rows.find((row) => row.period === "current");
    const prior = rows.find((row) => row.period === "previous");
    const current = metrics(now);
    const previous = metrics(prior);
    const coverage = comparisonCoverage(
      options,
      now ? numeric(now.covered) : 0,
      prior ? numeric(prior.covered) : 0,
    );
    return {
      current,
      previous,
      coverage,
      change: {
        clicks: coverage.complete ? current.clicks - previous.clicks : null,
        impressions: coverage.complete
          ? current.impressions - previous.impressions
          : null,
        position:
          !coverage.complete ||
          current.position === null ||
          previous.position === null
            ? null
            : current.position - previous.position,
      },
    };
  }
  return read(
    warehouse,
    options,
    (db) => `SELECT if(date > ${dateStart(1)}, 'current', 'previous') AS period,
      uniqExact(date) AS covered, ${metricsSql}
    FROM ${db}.site_report_by_site WHERE ${filter} AND date > ${dateStart(2)} AND date <= ${dateEnd}
    GROUP BY period`,
    compare,
    compare([]),
  );
}

export function searchTrend(
  warehouse: Warehouse,
  options: SearchConsoleOptions,
) {
  return read(
    warehouse,
    options,
    (db) =>
      `SELECT toString(date) AS day, ${metricsSql} FROM ${db}.site_report_by_site
      WHERE ${current} GROUP BY date ORDER BY date`,
    (rows) =>
      rows.flatMap((row) =>
        typeof row.day === "string" ? [{ day: row.day, ...metrics(row) }] : [],
      ),
    [],
  );
}

export async function decliningQueries(
  warehouse: Warehouse,
  options: SearchConsoleOptions,
) {
  const range = `${filter} AND date > ${dateStart(2)} AND date <= ${dateEnd}`;
  // Emit one independent coverage row even when there are no declines.
  // Measure the property before applying brand, keyword or result limits.
  const result = await read(
    warehouse,
    options,
    (db) =>
      `SELECT *, NULL AS currentDays, NULL AS previousDays FROM (
        SELECT query, sumIf(clicks, date > ${dateStart(1)}) AS clk,
          sumIf(clicks, date <= ${dateStart(1)}) AS previous,
          toInt64(clk) - toInt64(previous) AS change
        FROM ${db}.keyword_site_report_by_site
        WHERE ${range} AND query != '' ${brandFilter(options)}
        GROUP BY query HAVING change < 0 ORDER BY change, query LIMIT {limit:UInt32}
      )
      UNION ALL
      SELECT NULL, NULL, NULL, NULL,
        uniqExactIf(date, date > ${dateStart(1)}),
        uniqExactIf(date, date <= ${dateStart(1)})
      FROM ${db}.keyword_site_report_by_site WHERE ${range}`,
    (rows) => rows,
    [],
  );
  const dates = result.data.find((row) => row.query === null);
  const coverage = comparisonCoverage(
    options,
    numeric(dates?.currentDays),
    numeric(dates?.previousDays),
  );
  const data = coverage.complete
    ? result.data.flatMap((row) =>
        typeof row.query === "string"
          ? [
              {
                query: row.query,
                clicks: numeric(row.clk) ?? 0,
                previous: numeric(row.previous) ?? 0,
                change: numeric(row.change) ?? 0,
              },
            ]
          : [],
      )
    : [];
  return { ...result, coverage, data };
}

export function competingPages(
  warehouse: Warehouse,
  options: SearchConsoleOptions,
) {
  return read(
    warehouse,
    options,
    (db) =>
      `SELECT query, uniqExact(page) AS pageCount, sum(impressions) AS impr,
        sum(clicks) AS clk, groupUniqArray(10)(page) AS pages
      FROM ${db}.keyword_page_report WHERE ${current} AND query != '' ${brandFilter(options)} AND page != ''
      GROUP BY query HAVING pageCount > 1 ORDER BY impr DESC, query LIMIT {limit:UInt32}`,
    (rows) =>
      rows.flatMap((row) =>
        typeof row.query === "string"
          ? [
              {
                query: row.query,
                impressions: numeric(row.impr) ?? 0,
                clicks: numeric(row.clk) ?? 0,
                pageCount: numeric(row.pageCount) ?? 0,
                pages: Array.isArray(row.pages) ? row.pages : [],
              },
            ]
          : [],
      ),
    [],
  );
}

export async function searchConsoleReport(
  warehouse: Warehouse,
  options: SearchConsoleOptions,
  includeDiagnostics = true,
) {
  const property = await findProperty(warehouse, options);
  const range = { ...options, property: property ?? null };
  const [totals, trend, striking, queries, pages, declines, competing] =
    await Promise.all([
      periodComparison(warehouse, range),
      searchTrend(warehouse, range),
      strikingDistanceQueries(warehouse, range),
      topQueries(warehouse, range),
      topPages(warehouse, range),
      includeDiagnostics ? decliningQueries(warehouse, range) : null,
      includeDiagnostics ? competingPages(warehouse, range) : null,
    ]);
  return {
    connected: totals.connected,
    /** The last day with data, and how many days the numbers cover. */
    through: property?.last ?? null,
    days: bounded(options.days, 28, 7, 180),
    totals: totals.data,
    trend: trend.data,
    striking: striking.data,
    queries: queries.data,
    pages: pages.data,
    declineCoverage: declines?.coverage ?? null,
    declines: totals.data.coverage.complete ? (declines?.data ?? []) : [],
    competing: competing?.data ?? [],
  };
}
