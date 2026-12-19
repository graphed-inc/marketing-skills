import type { AppSql, WarehouseRow, WarehouseValue } from "@graphed/cloud-sdk";
import type { Market } from "./inputs.js";
import { labsMarket } from "./market.js";
import { dataForSeo, number, record, string } from "./tool-results.js";

export function cachedKeywordCount(
  tool: string,
  input: WarehouseRow,
  output: WarehouseValue,
) {
  const overview = tool === "dataforseo:labs.domain_rank_overview.live";
  if (!overview && tool !== "dataforseo:labs.ranked_keywords.live") return null;
  const domain = string(input.target);
  const location = number(input.locationCode);
  const language = string(input.languageCode);
  if (domain === null || location === null || language === null) return null;

  const result = dataForSeo(output);
  const filters = overview ? undefined : input.filters;
  const firstItem = Array.isArray(result.items) ? result.items[0] : undefined;
  const organic = record(record(record(firstItem).metrics).organic);
  return {
    domain,
    location,
    language,
    source: overview
      ? "domain-overview"
      : filters === undefined
        ? "ranked-unfiltered"
        : "ranked-filtered",
    filters: JSON.stringify(filters ?? null),
    count: number(overview ? organic.count : result.total_count),
  };
}

/** The caller saves the count itself, so its source rows need no rebuild. */
export async function countsSaved(sql: AppSql) {
  await sql`SELECT set_config('seo_research.counts_saved', 'on', true)`;
}

export async function backfillKeywordCounts(
  sql: AppSql,
  market: Market,
  domains: string[],
) {
  await sql`SELECT pg_advisory_xact_lock(hashtext('seo-research.keyword_counts'))`;
  // Clear recorded changes before the next statement reads the sources. A
  // write that commits in between keeps its own record for the next read.
  await sql`
    WITH changed AS (
      DELETE FROM "seo-research".keyword_count_changes
      WHERE domain IN (SELECT jsonb_array_elements_text(${JSON.stringify(domains)}::jsonb))
        AND location = ${String(market.location)}::text AND language = ${market.language}::text
      RETURNING domain
    ), cleared AS (
      DELETE FROM "seo-research".keyword_count_backfills
      WHERE domain IN (SELECT domain FROM changed)
        AND location = ${market.location}::int AND language = ${market.language}::text
    )
    DELETE FROM "seo-research".keyword_count_observations
    WHERE domain IN (SELECT domain FROM changed)
      AND location = ${market.location}::int AND language = ${market.language}::text
  `;
  // Claim each domain and seed its observations in one statement. The
  // marker also covers domains with no surviving cache entry or report.
  await sql`
    WITH claimed AS (
      INSERT INTO "seo-research".keyword_count_backfills (domain, location, language)
      SELECT DISTINCT domain, ${market.location}::int, ${market.language}::text
      FROM jsonb_array_elements_text(${JSON.stringify(domains)}::jsonb) AS targets(domain)
      ORDER BY domain
      ON CONFLICT DO NOTHING
      RETURNING domain, location, language
    ), cache_counts AS (
      SELECT claimed.domain, claimed.location, claimed.language,
        CASE WHEN tool = 'dataforseo:labs.domain_rank_overview.live' THEN 'domain-overview'
          WHEN input ? 'filters' THEN 'ranked-filtered' ELSE 'ranked-unfiltered'
        END AS source,
        CASE WHEN tool = 'dataforseo:labs.ranked_keywords.live'
          THEN coalesce(input->'filters', 'null'::jsonb) ELSE 'null'::jsonb END AS filters,
        input_hash,
        CASE WHEN tool = 'dataforseo:labs.domain_rank_overview.live'
          THEN result #> '{tasks,0,result,0,items,0,metrics,organic,count}'
          ELSE result #> '{tasks,0,result,0,total_count}'
        END AS count,
        expires_at AS recency, expires_at
      FROM "seo-research".tool_cache
      JOIN claimed ON claimed.domain = input->>'target'
      WHERE expires_at > now() AND input @> ${JSON.stringify(labsMarket(market))}::jsonb
        AND tool IN ('dataforseo:labs.domain_rank_overview.live', 'dataforseo:labs.ranked_keywords.live')
    ), report_counts AS (
      SELECT DISTINCT ON (claimed.domain) claimed.domain, claimed.location, claimed.language,
        'site-overview' AS source, 'null'::jsonb AS filters, '' AS input_hash,
        result->'rankedKeywordCount' AS count, completed_at AS recency, NULL::timestamptz AS expires_at
      FROM "seo-research".reports JOIN claimed USING (domain)
      WHERE kind = 'site-overview'
        AND input->'location' = to_jsonb(claimed.location)
        AND input->>'language' = claimed.language
        AND jsonb_typeof(result->'rankedKeywordCount') = 'number'
      ORDER BY claimed.domain, completed_at DESC
    ), counts AS (
      SELECT * FROM cache_counts UNION ALL SELECT * FROM report_counts
    )
    INSERT INTO "seo-research".keyword_count_observations AS saved
      (domain, location, language, source, filters, input_hash, count, recency, expires_at)
    SELECT domain, location, language, source, filters, input_hash,
      CASE WHEN jsonb_typeof(count) = 'number' THEN count::double precision END,
      recency, expires_at
    FROM counts
    ON CONFLICT (domain, location, language, source, filters, input_hash)
    DO UPDATE SET count = excluded.count, recency = excluded.recency, expires_at = excluded.expires_at
    WHERE saved.recency < excluded.recency
  `;
}
