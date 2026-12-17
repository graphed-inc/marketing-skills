import { progress } from "@graphed/cloud-sdk";
import type { keywordInput } from "../inputs.js";
import type { z } from "zod";
import { readProject } from "./settings.js";
import { cachedToolCall } from "./paid-tools.js";
import { saveReport } from "./storage.js";
import {
  autocompleteMetricLimit,
  autocompletePrefixes,
  keywordBatchSize,
  keywordRows,
  rankKeywordIdeas,
  relatedKeywordLimit,
  type KeywordMetrics,
} from "../keywords.js";
import { configuredMarket, labsMarket, serperMarket } from "../market.js";
import { record, records, string, researchTools } from "../tool-results.js";
import { reconcileBilling } from "./reconcile-billing.js";

export async function keywordResearch(request: z.output<typeof keywordInput>) {
  "use workflow";
  try {
    return await collectKeywordResearch(request);
  } finally {
    await reconcileBilling();
  }
}

async function collectKeywordResearch(request: z.output<typeof keywordInput>) {
  const settings = await readProject(request.projectId);
  const input = {
    ...request,
    ...configuredMarket(request, settings),
    domain: settings.domain,
  };
  const research = researchTools((tool, params) =>
    cachedToolCall(request.projectId, tool, params),
  );
  const { seed, limit } = input;
  const market = labsMarket(input);
  await progress({ message: "Finding keyword ideas and suggestions" });
  const [ideas, suggestions, related, ...autocomplete] = await Promise.all([
    research.dfsRows(
      "labs.keyword_ideas",
      { keywords: [seed], ...market },
      limit,
      keywordBatchSize,
    ),
    research.dfsRows(
      "labs.keyword_suggestions",
      {
        keyword: seed,
        ...market,
        order_by: ["keyword_info.search_volume,desc"],
      },
      limit,
      keywordBatchSize,
    ),
    research.dfsRows(
      "labs.related_keywords",
      {
        keyword: seed,
        ...market,
        depth: 2,
      },
      Math.min(limit, relatedKeywordLimit),
      keywordBatchSize,
    ),
    ...autocompletePrefixes.map((prefix) => {
      const params = { q: prefix + seed, ...serperMarket(input) };
      return research.attempt("serper:autocomplete", params, () =>
        research.lookup("serper:autocomplete", params),
      );
    }),
  ]);
  const keywords = new Map<string, KeywordMetrics & { sources: string[] }>();
  function add(rows: KeywordMetrics[], source: string) {
    for (const row of rows) {
      const existing = keywords.get(row.keyword);
      if (!existing) {
        keywords.set(row.keyword, { ...row, sources: [source] });
      } else if (!existing.sources.includes(source)) {
        existing.sources.push(source);
      }
    }
  }
  add(keywordRows(ideas), "ideas");
  add(keywordRows(suggestions), "suggestions");
  add(keywordRows(related, true), "related");
  const terms = new Set(
    autocomplete.flatMap((result) =>
      records(record(result).suggestions).flatMap(
        (item) => string(item.value)?.trim().toLowerCase() || [],
      ),
    ),
  );
  for (const term of terms) {
    if (term === seed || keywords.has(term)) terms.delete(term);
  }
  await progress({ message: "Looking up seed and autocomplete metrics" });
  const lookupTerms = [seed, ...terms].slice(0, autocompleteMetricLimit);
  const metrics: KeywordMetrics[] = [];
  for (let start = 0; start < lookupTerms.length; start += keywordBatchSize) {
    const overview = await research.tryDfs("labs.keyword_overview", {
      keywords: lookupTerms.slice(start, start + keywordBatchSize),
      ...market,
    });
    if (overview) metrics.push(...keywordRows(records(overview.items)));
  }
  add(metrics, "autocomplete");
  for (const term of terms) {
    if (!keywords.has(term))
      add(
        [
          {
            keyword: term,
            volume: null,
            cpc: null,
            kd: null,
            intent: null,
            avgRd: null,
            aio: false,
          },
        ],
        "autocomplete",
      );
  }
  keywords.delete(seed);
  research.requireResults();
  return saveReport("keyword-research", input, {
    seed,
    seedMetrics: metrics.find((row) => row.keyword === seed) ?? null,
    keywords: rankKeywordIdeas([...keywords.values()], seed, settings.about)
      .slice(0, limit)
      .map(({ row }) => row),
    ...(research.warnings.length ? { warnings: research.warnings } : {}),
    usage: research.usage,
  });
}
