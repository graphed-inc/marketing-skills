import type { WarehouseValue } from "@graphed/cloud-sdk";
import { z } from "zod";
import { isBranded } from "./analyze.js";
import { prompt, type Project } from "./inputs.js";
import { dataForSeo, number, record, records, string } from "./tool-results.js";

const term = z.string().trim().toLowerCase().min(1).max(100);
export const keywordPlan = z.object({
  seeds: z.array(term).max(12),
  combos: z.array(term).max(60),
});
export const keywordSelection = z.object({
  picks: z
    .array(
      z.object({
        index: z.number().int().nonnegative(),
        topic: z.string().trim().max(120),
      }),
    )
    .max(60),
});

const commercial =
  /\b(best|top|vs|versus|alternatives?|compare|comparison|reviews?|software|tools?|platforms?|apps?|services?|agency|agencies|compan(?:y|ies)|providers?|vendors?|solutions?|for)\b/i;
const stop = new Set([
  "best",
  "top",
  "the",
  "a",
  "an",
  "of",
  "in",
  "to",
  "and",
]);

function cluster(keyword: string) {
  return keyword
    .replace(/\be[- ]commerce\b/g, "ecommerce")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word && !stop.has(word))
    .map((word) => word.replace(/ies$/, "y").replace(/([^s])s$/, "$1"))
    .sort()
    .join(" ");
}

export function keywordCandidates(
  project: Project,
  results: WarehouseValue[],
  minVolume: number,
) {
  const candidates = new Map<string, { keyword: string; volume: number }>();
  for (const result of results) {
    let rows;
    try {
      rows = records(dataForSeo(result).items);
    } catch {
      continue;
    }
    for (const row of rows) {
      const keyword = string(row.keyword)?.trim().toLowerCase();
      const volume = number(record(row.keyword_info).search_volume);
      const intent = string(record(row.search_intent_info).main_intent);
      if (
        !keyword ||
        keyword.length > 120 ||
        keyword.split(/\s+/).length < 3 ||
        !volume ||
        volume < minVolume ||
        !Number.isInteger(volume) ||
        volume > 2_147_483_647 ||
        (!commercial.test(keyword) &&
          intent !== "commercial" &&
          intent !== "transactional") ||
        isBranded(project, keyword)
      )
        continue;
      const key = cluster(keyword);
      const previous = candidates.get(key);
      if (!previous || volume > previous.volume)
        candidates.set(key, { keyword, volume });
    }
  }
  const sorted = [...candidates.values()].sort((a, b) => b.volume - a.volume);
  const tail = sorted
    .filter(({ keyword }) => keyword.includes(" for "))
    .slice(0, 150);
  return [
    ...tail,
    ...sorted
      .filter(({ keyword }) => !keyword.includes(" for "))
      .slice(0, 200 - tail.length),
  ];
}

export function keywordPicks(
  candidates: ReturnType<typeof keywordCandidates>,
  selection: z.output<typeof keywordSelection>,
  count: number,
) {
  const seen = new Set<number>();
  return selection.picks
    .flatMap(({ index, topic }) => {
      const candidate = candidates[index];
      if (!candidate || seen.has(index)) return [];
      seen.add(index);
      return [
        prompt.parse({
          text: candidate.keyword,
          volume: candidate.volume,
          topic,
          source: "keyword",
          funnel: "bottom",
        }),
      ];
    })
    .slice(0, count);
}
