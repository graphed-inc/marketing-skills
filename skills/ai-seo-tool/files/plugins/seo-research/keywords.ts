import type { WarehouseRow, WarehouseValue } from "@graphed/cloud-sdk";
import type { Market } from "./inputs.js";
import { labsMarket } from "./market.js";
import {
  number,
  record,
  records,
  string,
  type ResearchTools,
} from "./tool-results.js";

export function keywordMetrics(value: WarehouseValue | undefined) {
  const row = record(value);
  const keyword = string(row.keyword)?.trim().toLowerCase();
  if (!keyword) return null;
  const info = record(row.keyword_info);
  const features = record(row.serp_info).serp_item_types;
  return {
    keyword,
    volume: number(info.search_volume),
    kd: number(record(row.keyword_properties).keyword_difficulty),
    cpc: number(info.cpc),
    intent: string(record(row.search_intent_info).main_intent),
    avgRd: number(record(row.avg_backlinks_info).referring_domains),
    aio: Array.isArray(features) && features.includes("ai_overview"),
  };
}

export type KeywordMetrics = NonNullable<ReturnType<typeof keywordMetrics>>;

export function keywordRows(rows: WarehouseRow[], nested = false) {
  return rows.flatMap((row) => {
    const metrics = keywordMetrics(nested ? row.keyword_data : row);
    return metrics ? [metrics] : [];
  });
}

export function rankedRow(row: WarehouseRow) {
  const keyword = keywordMetrics(row.keyword_data);
  const serp = record(record(row.ranked_serp_element).serp_item);
  const position = number(serp.rank_group);
  if (!keyword || position === null || position < 1) return [];
  return [
    {
      ...keyword,
      position,
      url: string(serp.url),
      trafficEstimate: number(serp.etv),
    },
  ];
}

export type RankedKeyword = ReturnType<typeof rankedRow>[number];

const rankedKeywordByteBudget = 3_000_000;
const rankedKeywordBytesPerRow = 4_300;
// At ~4.3 KB per row, 3 MB holds ~697 rows. Round down to 650 for margin
// below both the page budget and the gateway's 4 MiB response limit.
export const rankedKeywordPageSize =
  Math.floor(rankedKeywordByteBudget / rankedKeywordBytesPerRow / 50) * 50;
export const rankedKeywordSampleSize = 1_000;
export const keywordBatchSize = 100;
export const relatedKeywordLimit = 300;
export const autocompleteMetricLimit = 700;
export const autocompletePrefixes = ["", "how ", "best ", "what ", "why "];
export const relevantPageSize = 150;
export const rankedKeywordVolumeField =
  "keyword_data.keyword_info.search_volume";

export async function rankedKeywords(
  tools: ResearchTools,
  target: string,
  market: Market,
  samples: number,
  minVolume = 0,
  cached?: { keywords: RankedKeyword[]; rows: number; total: number | null },
) {
  const keywords = [...(cached?.keywords ?? [])];
  let total = cached?.total ?? null;
  for (
    let offset = cached?.rows ?? 0;
    offset < samples * rankedKeywordSampleSize &&
    (total === null || offset < total);
  ) {
    // An incomplete cached prefix can resume at its last offset. After a live
    // page, only start a second sample if the endpoint confirms more results.
    if (
      offset >= rankedKeywordSampleSize &&
      total === null &&
      offset !== cached?.rows
    )
      break;
    const limit = Math.min(
      rankedKeywordPageSize,
      rankedKeywordSampleSize - (offset % rankedKeywordSampleSize),
    );
    const result = await tools.tryDfs("labs.ranked_keywords", {
      target,
      ...labsMarket(market),
      limit,
      offset,
      order_by: [`${rankedKeywordVolumeField},desc`],
      ...(minVolume > 0
        ? { filters: [[rankedKeywordVolumeField, ">=", minVolume]] }
        : {}),
    });
    if (!result) break;
    const rows = records(result.items);
    total = number(result.total_count) ?? total;
    keywords.push(...rows.flatMap(rankedRow));
    offset += rows.length;
    if (rows.length < limit || (total !== null && total <= offset)) break;
  }
  return { keywords, total: total ?? keywords.length };
}

const ideaStopWords = new Set(
  "a an and are at best buy can custom for free from how in is near of on or the to tool top what when where why with your".split(
    " ",
  ),
);

function ideaTokens(phrase: string) {
  return new Set(
    (phrase.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
      .map((word) => word.replace(/(?<=\p{L}{3})(?<![su])s$/u, ""))
      .filter((word) => !ideaStopWords.has(word)),
  );
}

const topographicTerms = new Set([
  "topo",
  "topographic",
  "topographical",
  "topography",
]);
const terrainTerms = new Set(["elevation", "contour"]);

export function rankKeywordIdeas<
  T extends { keyword: string; volume: number | null },
>(rows: T[], seed: string, about = "") {
  const seedTokens = ideaTokens(seed);
  const topographic = [...seedTokens].some((term) =>
    topographicTerms.has(term),
  );
  const topicTokens = ideaTokens(about);

  return rows
    .map((row) => {
      const tokens = [...ideaTokens(row.keyword)];
      const seedMatches = tokens.filter(
        (term) => seedTokens.has(term) && !(topographic && term === "map"),
      ).length;
      const topicMatches = tokens.filter(
        (term) => topicTokens.has(term) && !seedTokens.has(term),
      ).length;
      const topology =
        topographic && tokens.some((term) => topographicTerms.has(term));
      const terrain =
        topographic && tokens.some((term) => terrainTerms.has(term));
      const exact = row.keyword === seed;
      const relevant =
        exact ||
        !seedTokens.size ||
        seedMatches > 0 ||
        topology ||
        terrain ||
        topicMatches >= 2;
      const score =
        Number(exact) * 100 +
        seedMatches * 4 +
        Number(topology) * 3 +
        Number(terrain) * 2 +
        Math.min(topicMatches, 3);
      return { row, relevant, score };
    })
    .sort(
      (a, b) =>
        Number(b.relevant) - Number(a.relevant) ||
        b.score - a.score ||
        (b.row.volume ?? 0) - (a.row.volume ?? 0) ||
        a.row.keyword.localeCompare(b.row.keyword, "en-US"),
    );
}
