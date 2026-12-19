import type { AppTools } from "@graphed/cloud-sdk";
import {
  numeric,
  preferredSearchConsoleSite,
  searchConsoleSites,
} from "@graphed-plugins/seo-research/search-console";
import {
  periodDates,
  type SearchEvidence,
  type SearchPeriod,
} from "./inputs.js";
import { pageUrl } from "./pages.js";

type Warehouse = Pick<AppTools["warehouse"], "query">;

/** For all the reads together, so saving the keyword fits in one request. */
const timeLimitMs = 10_000;

/**
 * Reads what Search Console recorded for each keyword on the project's own
 * property. Keywords must be lowercase. A keyword with no rows is left out.
 */
async function read(
  warehouse: Warehouse,
  project: { domain: string; gscSite: string | null },
  keywords: string[],
  { days, through }: SearchPeriod,
) {
  if (project.gscSite === null) return new Map<string, SearchEvidence>();
  const property = preferredSearchConsoleSite(
    await searchConsoleSites(warehouse),
    project.domain,
    project.gscSite,
  );
  if (!property) return new Map<string, SearchEvidence>();
  const last = property.last < through ? property.last : through;
  const params = { site: property.site, through: last, days, keywords };
  const matching = `site = %(site)s AND search_type = 'web' AND has({keywords:Array(String)}, lowerUTF8(query))
    AND date > toDate(%(through)s) - toIntervalDay({days:UInt32}) AND date <= toDate(%(through)s)`;
  const [totals, pages] = await Promise.all([
    warehouse.query({
      sql: `SELECT lowerUTF8(query) AS keyword, sum(clicks) AS clk, sum(impressions) AS impr,
        sum(position * impressions) / nullIf(sum(impressions), 0) AS pos
        FROM \`${property.database}\`.keyword_site_report_by_site WHERE ${matching} GROUP BY keyword`,
      params,
    }),
    // The numbers are still useful when the page report is not synced.
    warehouse
      .query({
        sql: `SELECT lowerUTF8(query) AS keyword, page, sum(clicks) AS clk, sum(impressions) AS impr
        FROM \`${property.database}\`.keyword_page_report WHERE ${matching} AND page != ''
        GROUP BY keyword, page ORDER BY clk DESC, impr DESC, page LIMIT 1 BY keyword`,
        params,
      })
      .catch(() => ({ rows: [] })),
  ]);
  const ranking = new Map(
    pages.rows.map(({ keyword, page }) => [
      keyword,
      typeof page === "string" ? pageUrl(page) : null,
    ]),
  );
  const dates = periodDates({ days, through: last });
  return new Map(
    totals.rows.flatMap(({ keyword, clk, impr, pos }) =>
      typeof keyword === "string"
        ? [
            [
              keyword,
              {
                site: property.site,
                ...dates,
                position: numeric(pos),
                impressions: numeric(impr) ?? 0,
                clicks: numeric(clk) ?? 0,
                page: ranking.get(keyword) ?? null,
              } satisfies SearchEvidence,
            ] as const,
          ]
        : [],
    ),
  );
}

/** Evidence is a bonus, so a slow or failing warehouse never stops a keyword. */
export async function readSearchEvidence(
  warehouse: Warehouse,
  ...request: [
    project: { domain: string; gscSite: string | null },
    keywords: string[],
    period: SearchPeriod,
  ]
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeLimit = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("Search Console took too long to answer")),
      timeLimitMs,
    );
  });
  try {
    return await read(
      {
        query: (input) => Promise.race([warehouse.query(input), timeLimit]),
      },
      ...request,
    );
  } catch (error) {
    console.warn("Search Console evidence was unavailable", error);
    return new Map<string, SearchEvidence>();
  } finally {
    clearTimeout(timer);
  }
}
