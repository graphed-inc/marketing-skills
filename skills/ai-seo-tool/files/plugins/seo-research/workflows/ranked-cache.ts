import { withStepContext, type WarehouseRow } from "@graphed/cloud-sdk";
import { z } from "zod";
import type { Market } from "../inputs.js";
import {
  keywordMetrics,
  rankedKeywordSampleSize,
  rankedKeywordVolumeField,
  rankedRow,
  type RankedKeyword,
} from "../keywords.js";
import { labsMarket } from "../market.js";
import { dataForSeo, number, records } from "../tool-results.js";

type CachedPage = { offset: number; limit: number; result: WarehouseRow };

function cachedPrefix(
  pages: CachedPage[],
  minVolume: number,
  rowLimit: number,
) {
  const keywords: RankedKeyword[] = [];
  let offset = 0;
  let rows = 0;
  let total: number | null = null;
  // Prefer the longest page if both old and new page sizes exist.
  for (const page of pages.sort(
    (a, b) => a.offset - b.offset || b.limit - a.limit,
  )) {
    if (page.offset !== offset) continue;
    const items = records(page.result.items);
    for (const item of items) {
      const volume = keywordMetrics(item.keyword_data)?.volume;
      if (minVolume > 0 && volume != null && volume < minVolume) {
        // The cached response is sorted by volume descending.
        total = rows;
        break;
      }
      if (minVolume > 0 && volume == null) continue;
      keywords.push(...rankedRow(item));
      if (++rows === rowLimit) break;
    }
    offset += items.length;
    if (
      items.length < page.limit ||
      (number(page.result.total_count) ?? Infinity) <= offset
    )
      total = rows;
    if (total !== null || rows === rowLimit) break;
  }
  return { keywords, rows, total };
}

export async function readOwnRankedKeywords(
  target: string,
  market: Market,
  minVolume: number,
  samples: number,
) {
  "use step";
  return withStepContext(async ({ sql }) => {
    const rowLimit = samples * rankedKeywordSampleSize;
    const scope = {
      target,
      ...labsMarket(market),
      order_by: [`${rankedKeywordVolumeField},desc`],
    };
    const cached = await sql<{ input: string; output: string }>`
      SELECT input::text, result::text AS output FROM tool_cache
      WHERE tool = 'dataforseo:labs.ranked_keywords.live' AND expires_at > now()
        AND input - ARRAY['offset', 'limit', 'filters'] = ${JSON.stringify(scope)}::jsonb
        AND (input->>'offset')::int < ${rowLimit}::int
    `;
    const groups = new Map<number, CachedPage[]>();
    for (const entry of cached) {
      const input = z
        .record(z.string(), z.json())
        .parse(JSON.parse(entry.input));
      const offset = number(input.offset);
      const limit = number(input.limit);
      if (offset === null || limit === null || limit <= 0) continue;
      const filter = input.filters;
      const threshold =
        filter === undefined
          ? 0
          : Array.isArray(filter) &&
              filter.length === 1 &&
              Array.isArray(filter[0]) &&
              filter[0].length === 3 &&
              filter[0][0] === rankedKeywordVolumeField &&
              filter[0][1] === ">="
            ? number(filter[0][2])
            : null;
      if (threshold === null || threshold > minVolume) continue;
      const pages = groups.get(threshold) ?? [];
      pages.push({
        offset,
        limit,
        result: dataForSeo(z.json().parse(JSON.parse(entry.output))),
      });
      groups.set(threshold, pages);
    }
    return [...groups.values()]
      .map((pages) => cachedPrefix(pages, minVolume, rowLimit))
      .filter((prefix) => prefix.rows > 0 || prefix.total === 0)
      .sort(
        (a, b) =>
          Number(b.total !== null) - Number(a.total !== null) ||
          b.rows - a.rows,
      )[0];
  });
}
