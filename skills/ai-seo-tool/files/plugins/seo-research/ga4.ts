import type { AppTools, WarehouseRow } from "@graphed/cloud-sdk";
import { cleanDomain } from "./market.js";
import { numeric } from "./search-console.js";

type Warehouse = AppTools["warehouse"];
const channelReport =
  "traffic_acquisition_session_default_channel_grouping_report";
const sourceReport = "traffic_acquisition_session_source_medium_report";
const reportTables = [
  "page_engagement_report",
  "pages_path_report",
  "landing_page_daily_session_source_medium",
  channelReport,
  sourceReport,
] as const;
type ReportTable = (typeof reportTables)[number];

export async function ga4Properties(warehouse: Warehouse) {
  const { rows } = await warehouse.query({
    sql: `SELECT database, name FROM system.tables
      WHERE name IN ('properties', ${reportTables.map((table) => `'${table}'`).join(", ")})
      ORDER BY database, name`,
  });
  const schemas = new Map<string, Set<string>>();
  for (const { database, name } of rows) {
    if (
      typeof database !== "string" ||
      !/^[a-z0-9_]+$/i.test(database) ||
      typeof name !== "string"
    )
      continue;
    const existing = schemas.get(database) ?? new Set();
    existing.add(name);
    schemas.set(database, existing);
  }

  const matches = [];
  for (const [database, available] of schemas) {
    if (
      !available.has("properties") ||
      !reportTables.some((table) => available.has(table))
    )
      continue;
    const schema = `\`${database}\``;
    const { rows } = await warehouse.query({
      sql: `SELECT name, display_name FROM ${schema}.properties ORDER BY name`,
    });
    for (const { name, display_name } of rows) {
      if (typeof name !== "string" || typeof display_name !== "string")
        continue;
      matches.push({ schema, available, property: name, label: display_name });
    }
  }
  return matches;
}

export function preferredGa4Property(
  choices: Awaited<ReturnType<typeof ga4Properties>>,
  domain: string,
  override: string | null = "auto",
  brandTerms: readonly string[] = [],
) {
  let selected = override;
  if (selected === "auto") {
    const host = cleanDomain(domain);
    let matches = choices.filter(({ label }) =>
      (label.toLowerCase().match(/(?:[a-z0-9-]+\.)+[a-z]{2,}/g) ?? []).some(
        (candidate) => cleanDomain(candidate) === host,
      ),
    );
    if (!matches.length) {
      const compact = (value: string) =>
        value.toLowerCase().replace(/[^a-z0-9]/g, "");
      const names = new Set(
        [host.split(".")[0] ?? "", ...brandTerms].map(compact).filter(Boolean),
      );
      matches = choices.filter(({ label }) => names.has(compact(label)));
    }
    const [only, ...others] = new Set(matches.map(({ property }) => property));
    if (only === undefined || others.length) return undefined;
    selected = only;
  }
  const coverage = (available: Set<string>) =>
    reportTables.filter((table) => available.has(table)).length;
  return choices
    .filter(({ property }) => property === selected)
    .sort((a, b) => coverage(b.available) - coverage(a.available))[0];
}

export async function readGa4(
  warehouse: Warehouse,
  domain: string,
  days: number,
  override?: string | null,
  brandTerms?: readonly string[],
) {
  if (override === null) return { connected: false as const };
  const source = preferredGa4Property(
    await ga4Properties(warehouse),
    domain,
    override,
    brandTerms,
  );
  if (!source) return { connected: false as const };
  const { schema, available, property } = source;
  const read = async (
    table: ReportTable,
    select: string,
    group: string,
    order = "",
  ) => {
    if (!available.has(table)) return [];
    const { rows } = await warehouse.query({
      sql: `SELECT ${select} FROM ${schema}.${table}
        WHERE property = %(property)s AND date > today() - toIntervalDay({days:UInt32})
        GROUP BY ${group} ${order}`,
      params: { property, days },
    });
    return rows;
  };
  const readSources = async () => {
    const sources = await read(
      sourceReport,
      "concat(coalesce(session_source, '(not set)'), ' / ', coalesce(session_medium, '(not set)')) AS source, sum(sessions) AS sessions, sum(engaged_sessions) AS engaged",
      "source",
      "ORDER BY sessions DESC",
    );
    const legacySources = sources.length
      ? []
      : await read(
          "landing_page_daily_session_source_medium",
          "session_source_medium AS source, sum(sessions) AS sessions",
          "source",
          "ORDER BY sessions DESC",
        );
    return { sources, legacySources };
  };
  const [engagement, conversions, channels, sourceRows] = await Promise.all([
    read(
      "page_engagement_report",
      "page_path, sumOrNull(sessions) AS sessions, sumOrNull(engaged_sessions) AS engaged",
      "page_path",
    ),
    read(
      "pages_path_report",
      "page_path, sum(key_events) AS keyEvents, sum(total_revenue) AS revenue, sum(screen_page_views) AS views, sum(total_users) AS users, sum(user_engagement_duration) AS engagementDuration",
      "page_path",
    ),
    read(
      channelReport,
      "session_default_channel_grouping AS channel, sum(sessions) AS sessions, sum(engaged_sessions) AS engaged",
      "channel",
    ),
    readSources(),
  ]);
  const sum = (rows: WarehouseRow[], field: string) =>
    rows.reduce((total, row) => total + (numeric(row[field]) ?? 0), 0);
  const has = (rows: WarehouseRow[], field: string) =>
    rows.some((row) => numeric(row[field]) !== null);
  const hasPageSessions = available.has("page_engagement_report");
  const pages = new Map<
    string,
    {
      page: string;
      sessions: number | null;
      engaged: number | null;
      keyEvents: number;
      revenue: number;
      views: number;
      users: number | null;
      engagementDuration: number | null;
    }
  >();
  for (const row of [...engagement, ...conversions]) {
    const page = row.page_path;
    if (typeof page !== "string") continue;
    const entry = pages.get(page) ?? {
      page,
      sessions: null,
      engaged: null,
      keyEvents: 0,
      revenue: 0,
      views: 0,
      users: null,
      engagementDuration: null,
    };
    // Each report is grouped by page path. Only the engagement report has session metrics.
    entry.sessions = numeric(row.sessions) ?? entry.sessions;
    entry.engaged = numeric(row.engaged) ?? entry.engaged;
    entry.keyEvents += numeric(row.keyEvents) ?? 0;
    entry.revenue += numeric(row.revenue) ?? 0;
    entry.views += numeric(row.views) ?? 0;
    entry.users = numeric(row.users) ?? entry.users;
    entry.engagementDuration =
      numeric(row.engagementDuration) ?? entry.engagementDuration;
    pages.set(page, entry);
  }
  const { sources, legacySources } = sourceRows;
  const acquisition = sources.length ? sources : legacySources;
  // Use one session-scoped breakdown for site totals. A session can visit
  // several pages, so page engagement is only a fallback for legacy syncs.
  const sessionRows = channels.length
    ? channels
    : acquisition.length ? acquisition : engagement;
  const engagedRows = channels.length
    ? channels
    : sources.length ? sources : engagement;
  const organicRows = channels.length
    ? channels.filter(({ channel }) => channel === "Organic Search")
    : acquisition.filter(
        ({ source }) =>
          typeof source === "string" && /\/ organic\s*$/i.test(source),
      );
  const measured = {
    sessions: has(sessionRows, "sessions"),
    engaged: has(engagedRows, "engaged"),
    organicSessions: channels.length > 0 || acquisition.length > 0,
  };
  return {
    connected: true as const,
    hasData: pages.size > 0 || sessionRows.length > 0,
    property,
    hasPageSessions,
    sessions: sum(sessionRows, "sessions"),
    engaged: sum(engagedRows, "engaged"),
    keyEvents: sum(conversions, "keyEvents"),
    revenue: sum(conversions, "revenue"),
    organicSessions: sum(organicRows, "sessions"),
    // Totals that are 0 only because no synced report measures them.
    unavailable: Object.entries(measured).flatMap(([total, known]) =>
      known ? [] : [total],
    ),
    sources: acquisition.slice(0, 15).map((row) => ({
      source: String(row.source),
      sessions: numeric(row.sessions) ?? 0,
    })),
    pages: [...pages.values()]
      .sort(
        (a, b) =>
          (hasPageSessions ? (b.sessions ?? 0) - (a.sessions ?? 0) : 0) ||
          b.views - a.views,
      )
      .slice(0, 100)
      .map(({ engagementDuration, ...row }) => ({
        ...row,
        avgEngagementSeconds:
          row.users && engagementDuration !== null
            ? engagementDuration / row.users
            : null,
        engagementRate:
          row.sessions && row.engaged !== null
            ? row.engaged / row.sessions
            : null,
      })),
  };
}
