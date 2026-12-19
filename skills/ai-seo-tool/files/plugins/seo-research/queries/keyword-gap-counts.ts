import { query, type AppSql } from "@graphed/cloud-sdk";
import {
  gapInput,
  projectInput,
  type Market,
  type SeoContext,
} from "../inputs.js";
import { backfillKeywordCounts } from "../keyword-count-observations.js";
import { rankedKeywordVolumeField } from "../keywords.js";
import { getProject } from "../projects.js";

const priority = {
  "domain-overview": 1,
  "site-overview": 1,
  "ranked-unfiltered": 2,
  "ranked-filtered": 3,
};

type CountRow = {
  domain: string;
  backfilled: boolean;
  source: keyof typeof priority | null;
  count: number | null;
};

function readCounts(
  sql: AppSql,
  market: Market,
  domains: string[],
  minVolume: number,
) {
  const filters = JSON.stringify([[rankedKeywordVolumeField, ">=", minVolume]]);
  return sql<CountRow>`
    SELECT targets.domain, backfills.domain IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "seo-research".keyword_count_changes AS changes
        WHERE changes.domain = targets.domain AND changes.location = ${String(market.location)}::text
          AND changes.language = ${market.language}
      ) AS backfilled,
      latest.source, latest.count
    FROM jsonb_array_elements_text(${JSON.stringify(domains)}::jsonb) AS targets(domain)
    LEFT JOIN "seo-research".keyword_count_backfills AS backfills
      ON backfills.domain = targets.domain AND backfills.location = ${market.location}::int
      AND backfills.language = ${market.language}
    LEFT JOIN LATERAL (
      SELECT observation.*
      FROM (VALUES ('domain-overview'), ('site-overview'), ('ranked-unfiltered'), ('ranked-filtered')) AS sources(source)
      CROSS JOIN LATERAL (
        SELECT source, count, recency, expires_at
        FROM "seo-research".keyword_count_observations
        WHERE domain = targets.domain AND location = ${market.location}::int
          AND language = ${market.language} AND source = sources.source
          AND filters = CASE WHEN sources.source = 'ranked-filtered'
            THEN ${filters}::jsonb ELSE 'null'::jsonb END
          AND count IS NOT NULL
        ORDER BY recency DESC NULLS LAST
        LIMIT 1
      ) AS observation
      WHERE observation.expires_at IS NULL OR observation.expires_at > now()
    ) AS latest ON true
    ORDER BY targets.domain, latest.recency DESC
  `;
}

export default query(
  { input: projectInput.extend({ minVolume: gapInput.shape.minVolume }) },
  async (
    { projectId, minVolume },
    { sql, settings }: Pick<SeoContext, "sql" | "settings">,
  ) => {
    const project = await getProject(sql, settings, projectId);
    const domains = [...new Set([project.domain, ...project.competitors])];
    let rows = await readCounts(sql, project, domains, minVolume);
    const missing = [
      ...new Set(
        rows.filter((row) => !row.backfilled).map((row) => row.domain),
      ),
    ];
    if (missing.length) {
      await backfillKeywordCounts(sql, project, missing);
      rows = await readCounts(sql, project, domains, minVolume);
    }

    // Rows arrive newest first per domain. Preserve the original tie-break
    // between a report and a domain overview by keeping the first at that priority.
    const best = new Map<string, { rank: number; count: number }>();
    for (const { domain, source, count } of rows) {
      if (source === null || count === null) continue;
      const rank = priority[source];
      if (rank < (best.get(domain)?.rank ?? Infinity))
        best.set(domain, { rank, count });
    }
    return Object.fromEntries(
      [...best].flatMap(([domain, { count }]) =>
        Number.isSafeInteger(count) && count >= 0 ? [[domain, count]] : [],
      ),
    );
  },
);
