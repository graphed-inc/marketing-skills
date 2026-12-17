import type { AppTools, WarehouseValue } from "@graphed/cloud-sdk";
import { cleanDomain } from "./market.js";
import { promptKey } from "./projects.js";

type Warehouse = AppTools["warehouse"];
const tables = {
  gsc: [
    "keyword_site_report_by_site",
    // site_report_by_page has no page column; only keyword_page_report does.
    "keyword_page_report",
  ],
  ga4: [
    "properties",
    "traffic_acquisition_session_source_medium_report",
    "landing_page_daily_session_source_medium",
  ],
} as const;

async function schemas(warehouse: Warehouse, names: readonly string[]) {
  const { rows } = await warehouse.query({
    sql: "SELECT database, name FROM system.tables WHERE name IN {names:Array(String)} ORDER BY database, name",
    params: { names: [...names] },
  });
  const databases = new Map<string, Set<string>>();
  for (const { database, name } of rows) {
    if (
      typeof database !== "string" ||
      !/^[a-z0-9_]+$/i.test(database) ||
      typeof name !== "string"
    )
      continue;
    const available = databases.get(database) ?? new Set();
    available.add(name);
    databases.set(database, available);
  }
  return [...databases].map(([database, available]) => ({
    schema: `\`${database}\``,
    available,
  }));
}

export async function ga4Properties(warehouse: Warehouse) {
  const matches = [];
  for (const entry of await schemas(warehouse, tables.ga4)) {
    if (
      !entry.available.has("properties") ||
      (!entry.available.has(tables.ga4[1]) &&
        !entry.available.has(tables.ga4[2]))
    )
      continue;
    const { rows } = await warehouse.query({
      sql: `SELECT name, display_name FROM ${entry.schema}.properties ORDER BY name`,
    });
    for (const { name, display_name } of rows) {
      if (typeof name === "string")
        matches.push({
          ...entry,
          property: name,
          label: typeof display_name === "string" ? display_name : name,
        });
    }
  }
  return matches;
}

export function preferredGa4Property(
  choices: Awaited<ReturnType<typeof ga4Properties>>,
  domain: string,
  override: string | null = "auto",
  brand = "",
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
        [host.split(".")[0] ?? "", brand].map(compact).filter(Boolean),
      );
      matches = choices.filter(({ label }) => names.has(compact(label)));
    }
    const [only, ...others] = new Set(matches.map(({ property }) => property));
    if (only === undefined || others.length) return undefined;
    selected = only;
  }
  const coverage = (available: Set<string>) =>
    tables.ga4.filter((table) => available.has(table)).length;
  return choices
    .filter(({ property }) => property === selected)
    .sort((a, b) => coverage(b.available) - coverage(a.available))[0];
}

export async function searchConsoleSites(warehouse: Warehouse) {
  const matches = [];
  for (const entry of await schemas(warehouse, tables.gsc)) {
    if (!entry.available.has(tables.gsc[0])) continue;
    const { rows } = await warehouse.query({
      sql: `SELECT site, toString(max(date)) AS last FROM ${entry.schema}.keyword_site_report_by_site GROUP BY site`,
    });
    for (const { site, last } of rows) {
      if (typeof site === "string" && typeof last === "string")
        matches.push({ ...entry, site, last });
    }
  }
  return matches.sort(
    (a, b) => b.last.localeCompare(a.last) || a.site.localeCompare(b.site),
  );
}

export function preferredSearchConsoleSite(
  choices: Awaited<ReturnType<typeof searchConsoleSites>>,
  domain: string,
  override: string | null = "auto",
) {
  if (override !== "auto") return choices.find(({ site }) => site === override);
  return (
    choices.find(({ site }) => site === `sc-domain:${domain}`) ??
    choices.find(
      ({ site }) =>
        /^https?:\/\/[^/]+\/$/.test(site) && cleanDomain(site) === domain,
    ) ??
    choices.find(
      ({ site }) => /^https?:\/\//.test(site) && cleanDomain(site) === domain,
    )
  );
}

const assistants = [
  {
    id: "chatgpt",
    name: "ChatGPT",
    pattern: "chatgpt(?:\\.com)?|chat\\.openai\\.com|openai(?:\\.com)?",
  },
  {
    id: "gemini",
    name: "Gemini",
    pattern: "gemini(?:\\.google\\.com)?|bard(?:\\.google\\.com)?",
  },
  {
    id: "copilot",
    name: "Copilot",
    pattern: "copilot(?:\\.microsoft\\.com)?|bing\\.com/chat",
  },
  { id: "perplexity", name: "Perplexity", pattern: "perplexity(?:\\.ai)?" },
  { id: "claude", name: "Claude", pattern: "claude(?:\\.ai)?" },
  { id: "meta", name: "Meta AI", pattern: "meta\\.ai" },
  {
    id: "deepseek",
    name: "DeepSeek",
    pattern: "(?:chat\\.)?deepseek(?:\\.com)?",
  },
  { id: "grok", name: "Grok", pattern: "grok(?:\\.com)?" },
  { id: "you", name: "You.com", pattern: "you\\.com" },
];
const sourcePattern = (pattern: string) =>
  `(?:^|[ /])(?:www\\.)?(?:${pattern})(?:$|[ /])`;
const aiPattern = sourcePattern(
  assistants.map(({ pattern }) => pattern).join("|"),
);
function assistantOf(value: WarehouseValue | undefined) {
  if (typeof value !== "string") return;
  return assistants.find(({ pattern }) =>
    new RegExp(sourcePattern(pattern), "i").test(value),
  );
}

function numeric(value: WarehouseValue | undefined) {
  if (typeof value !== "number" && typeof value !== "string") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export function pathOf(value: string) {
  if (!value.startsWith("/") && !/^https?:\/\//i.test(value)) return null;
  try {
    return (
      new URL(value, "https://example.com").pathname.replace(/\/+$/, "") || "/"
    );
  } catch {
    return null;
  }
}

type Landing = { path: string; sessions: number; by: Record<string, number> };
type GscPage = { path: string; clicks: number; impressions: number };
type Question = {
  query: string;
  clicks: number;
  impressions: number;
  position: number | null;
};

export async function readGa4(
  warehouse: Warehouse,
  domain: string,
  days: number,
  override: string | null,
  brand?: string,
) {
  const property =
    override === null
      ? undefined
      : preferredGa4Property(
          await ga4Properties(warehouse),
          domain,
          override,
          brand,
        );
  const sources = new Map<
    string,
    { id: string; name: string; sessions: number }
  >();
  const landing = new Map<string, Landing>();
  if (!property)
    return {
      connected: false,
      property: null,
      sources: [],
      landing: [],
      sessions: 0,
      landingAvailable: false,
    };
  const params = { property: property.property, days, aiPattern };
  const hasSource = property.available.has(tables.ga4[1]);
  const hasLanding = property.available.has(tables.ga4[2]);
  const [bySource, byPage] = await Promise.all([
    hasSource
      ? warehouse.query({
          sql: `SELECT session_source AS source, sum(sessions) AS sessions
        FROM ${property.schema}.traffic_acquisition_session_source_medium_report
        WHERE property = %(property)s AND date > today() - toIntervalDay({days:UInt32})
          AND match(lowerUTF8(coalesce(session_source, '')), %(aiPattern)s)
        GROUP BY source ORDER BY sessions DESC, source`,
          params,
        })
      : { rows: [] },
    hasLanding
      ? warehouse.query({
          sql: `SELECT landing_page AS page, session_source_medium AS source, sum(sessions) AS sessions
        FROM ${property.schema}.landing_page_daily_session_source_medium
        WHERE property = %(property)s AND date > today() - toIntervalDay({days:UInt32})
          AND match(lowerUTF8(coalesce(session_source_medium, '')), %(aiPattern)s)
        GROUP BY page, source ORDER BY sessions DESC, page, source LIMIT 2000`,
          params,
        })
      : { rows: [] },
  ]);
  for (const row of hasSource ? bySource.rows : byPage.rows) {
    const assistant = assistantOf(row.source);
    if (!assistant) continue;
    const source = sources.get(assistant.id) ?? {
      id: assistant.id,
      name: assistant.name,
      sessions: 0,
    };
    source.sessions += numeric(row.sessions) ?? 0;
    sources.set(assistant.id, source);
  }
  for (const row of byPage.rows) {
    const assistant = assistantOf(row.source);
    const path = typeof row.page === "string" ? pathOf(row.page) : null;
    if (!assistant || !path) continue;
    const entry = landing.get(path) ?? { path, sessions: 0, by: {} };
    const sessions = numeric(row.sessions) ?? 0;
    entry.sessions += sessions;
    entry.by[assistant.id] = (entry.by[assistant.id] ?? 0) + sessions;
    landing.set(path, entry);
  }
  return {
    connected: true,
    property: property.property,
    landingAvailable: hasLanding,
    sessions: [...sources.values()].reduce(
      (total, row) => total + row.sessions,
      0,
    ),
    sources: [...sources.values()].sort((a, b) => b.sessions - a.sessions),
    landing: [...landing.values()].sort((a, b) => b.sessions - a.sessions),
  };
}

const searchConsoleDateFilter =
  "site = %(site)s AND search_type = 'web' AND date > toDate(%(through)s) - toIntervalDay({days:UInt32}) AND date <= toDate(%(through)s)";

export const searchQueryKey = (text: string) =>
  promptKey(text).replace(/\?+$/, "").trimEnd();

async function searchConsoleProperty(
  warehouse: Warehouse,
  domain: string,
  site: string | null,
) {
  if (site === null) return;
  return preferredSearchConsoleSite(
    await searchConsoleSites(warehouse),
    domain,
    site,
  );
}

export async function readSearchImpressions(
  warehouse: Warehouse,
  domain: string,
  days: number,
  site: string | null,
  queries: string[],
) {
  const impressions = new Map<string, number>();
  // "auto" (the default) costs one free metadata read on accounts without GSC.
  if (!site || !queries.length) return impressions;
  const property = await searchConsoleProperty(warehouse, domain, site);
  if (!property) return impressions;
  const normalized =
    "trimBoth(replaceRegexpAll(replaceRegexpAll(lowerUTF8(trimBoth(query)), '[[:space:]]+', ' '), '[?]+$', ''))";
  const { rows } = await warehouse.query({
    sql: `SELECT ${normalized} AS query_key, sum(impressions) AS impressions
      FROM ${property.schema}.keyword_site_report_by_site
      WHERE ${searchConsoleDateFilter} AND query_key IN {queries:Array(String)}
      GROUP BY query_key`,
    params: { site: property.site, through: property.last, days, queries },
  });
  for (const row of rows) {
    const count = numeric(row.impressions);
    if (typeof row.query_key === "string" && count !== null && count > 0)
      impressions.set(row.query_key, count);
  }
  return impressions;
}

const questionPattern =
  "^(how|what|which|who|why|when|where|is|are|can|does|do|should|best|top|compare|alternatives?)\\b";
export async function readSearchConsole(
  warehouse: Warehouse,
  domain: string,
  days: number,
  override: string | null,
) {
  const property = await searchConsoleProperty(warehouse, domain, override);
  const questions: Question[] = [];
  const pages: GscPage[] = [];
  if (!property)
    return {
      connected: false,
      site: null,
      through: null,
      questions,
      pages,
      pagesAvailable: false,
    };
  const params = { site: property.site, through: property.last, days };
  const pageTable = property.available.has("keyword_page_report")
    ? "keyword_page_report"
    : null;
  const [queryResult, pageResult] = await Promise.all([
    warehouse.query({
      sql: `SELECT query, sum(clicks) AS clicks, sum(impressions) AS impressions,
          sum(gsc.position * gsc.impressions) / nullIf(sum(gsc.impressions), 0) AS position
        FROM ${property.schema}.keyword_site_report_by_site AS gsc WHERE ${searchConsoleDateFilter} AND query != ''
          AND (match(lowerUTF8(query), %(questionPattern)s) OR positionCaseInsensitive(query, ' vs ') > 0
            OR endsWith(query, '?') OR length(splitByChar(' ', query)) >= 6)
        GROUP BY query HAVING impressions >= 5 ORDER BY impressions DESC, query LIMIT 300`,
      params: { ...params, questionPattern },
    }),
    pageTable
      ? warehouse.query({
          sql: `SELECT page, sum(clicks) AS clicks, sum(impressions) AS impressions
        FROM ${property.schema}.${pageTable} WHERE ${searchConsoleDateFilter} AND page != ''
        GROUP BY page ORDER BY clicks DESC, page LIMIT 2000`,
          params,
        })
      : { rows: [] },
  ]);
  for (const row of queryResult.rows) {
    if (typeof row.query === "string")
      questions.push({
        query: row.query,
        clicks: numeric(row.clicks) ?? 0,
        impressions: numeric(row.impressions) ?? 0,
        position: numeric(row.position),
      });
  }
  // Several GSC URLs can share a path (trailing slash, http/https).
  const byPath = new Map<string, GscPage>();
  for (const row of pageResult.rows) {
    const path = typeof row.page === "string" ? pathOf(row.page) : null;
    if (!path) continue;
    const page = byPath.get(path) ?? { path, clicks: 0, impressions: 0 };
    page.clicks += numeric(row.clicks) ?? 0;
    page.impressions += numeric(row.impressions) ?? 0;
    if (!byPath.has(path)) pages.push(page);
    byPath.set(path, page);
  }
  pages.sort((a, b) => b.clicks - a.clicks || a.path.localeCompare(b.path));
  return {
    connected: true,
    site: property.site,
    through: property.last,
    questions,
    pages,
    pagesAvailable: pageTable !== null,
  };
}

export function joinPages(
  citedUrls: { url: string; answers: number }[],
  landing: Landing[],
  gscPages: GscPage[],
) {
  const pages = new Map<
    string,
    {
      path: string;
      url: string | null;
      cited: number;
      aiSessions: number;
      by: Record<string, number>;
      googleClicks: number;
      googleImpressions: number;
    }
  >();
  function page(path: string) {
    const entry = pages.get(path) ?? {
      path,
      url: null,
      cited: 0,
      aiSessions: 0,
      by: {},
      googleClicks: 0,
      googleImpressions: 0,
    };
    pages.set(path, entry);
    return entry;
  }
  for (const { url, answers } of citedUrls) {
    const path = pathOf(url);
    if (!path) continue;
    const entry = page(path);
    entry.url ??= url;
    entry.cited += answers;
  }
  for (const { path, sessions, by } of landing) {
    const entry = page(path);
    entry.aiSessions = sessions;
    entry.by = by;
  }
  for (const { path, clicks, impressions } of gscPages) {
    const entry = page(path);
    entry.googleClicks += clicks;
    entry.googleImpressions += impressions;
  }
  return [...pages.values()].sort(
    (a, b) =>
      b.aiSessions + 5 * b.cited - a.aiSessions - 5 * a.cited ||
      b.googleClicks - a.googleClicks ||
      a.path.localeCompare(b.path),
  );
}
