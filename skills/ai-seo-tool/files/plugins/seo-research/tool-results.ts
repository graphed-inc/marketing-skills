import type { ToolRun, WarehouseRow, WarehouseValue } from "@graphed/cloud-sdk";

import { settleLlmCost } from "./ai-cost.js";

export function record(value: WarehouseValue | undefined): WarehouseRow {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value
    : {};
}

export function records(value: WarehouseValue | undefined): WarehouseRow[] {
  return Array.isArray(value) ? value.map(record) : [];
}

export function string(value: WarehouseValue | undefined) {
  return typeof value === "string" ? value : null;
}

export function number(value: WarehouseValue | undefined) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function dataForSeo(output: WarehouseValue) {
  const envelope = record(output);
  const [task] = records(envelope.tasks);
  const status = number(task?.status_code) ?? number(envelope.status_code);
  if (!task || (status !== null && status >= 40000)) {
    throw new Error(
      string(task?.status_message) ??
        string(envelope.status_message) ??
        "Invalid DataForSEO response",
    );
  }
  return records(task.result)[0] ?? {};
}

export function validateToolOutput(tool: string, output: WarehouseValue) {
  if (tool.startsWith("dataforseo:")) {
    const result = dataForSeo(output);
    if (tool === "dataforseo:on_page.lighthouse.live.json") {
      const error = record(result.runtimeError);
      if (
        Object.keys(error).length ||
        !Object.keys(record(result.categories)).length
      )
        throw new Error(
          string(error.message) ?? "Lighthouse returned no scores.",
        );
    }
  } else if (tool === "serper:search") {
    const { organic } = record(output);
    if (organic !== undefined && !Array.isArray(organic))
      throw new Error("Invalid Serper results");
  }
}

export const backlinkPageSize = 100;
export const linkGapPageMicros = 31_700;
// The observed average across a profile's small and full-page calls.
export const backlinkProfileCallMicros = 28_900;

export function backlinkCallMicros(rows: number) {
  return withMarkup(24_000 + 36 * rows);
}

function withMarkup(providerMicros: number) {
  return Math.ceil((providerMicros * 115) / 100);
}

export function labsToolMicros(rows: number, rowMicros = 138) {
  // Ranked keyword bills of 10.35 credits for 650 rows and 5.9892 for
  // 334 rows give 1.38 credits per request plus 0.0138 per returned row.
  // Ideas and suggestions match this rate at 2.76 credits for 100 rows.
  return 13_800 + Math.round(rowMicros * rows);
}

export function keywordOverviewMicros(rows: number) {
  // A 100-keyword batch billed 2.691 credits. Keep the Labs request fee
  // and estimate the remainder as 0.01311 credits per keyword.
  return labsToolMicros(rows, 131.1);
}

export function researchToolCost(
  tool: string,
  input: WarehouseRow,
  run: ToolRun,
) {
  if (run.billedMicros !== null) return settleLlmCost(run.billedMicros, 0);
  if (tool.startsWith("serper:")) return settleLlmCost(null, 1150);

  // DataForSEO returns the vendor charge in its response envelope before
  // the customer charge is settled. Catalog rates cover missing envelopes.
  const providerUsd = number(record(run.output).cost);
  const limit = number(input.limit);
  let providerMicros = 12_000;
  if (providerUsd !== null && providerUsd > 0)
    providerMicros = Math.round(providerUsd * 1_000_000);
  else if (tool.startsWith("dataforseo:labs.")) {
    const rows =
      limit ?? (Array.isArray(input.keywords) ? input.keywords.length : 1);
    return settleLlmCost(
      null,
      tool === "dataforseo:labs.keyword_overview.live"
        ? keywordOverviewMicros(rows)
        : labsToolMicros(rows),
    );
  } else if (tool === "dataforseo:backlinks.domain_intersection.live")
    return settleLlmCost(null, linkGapPageMicros);
  else if (tool.startsWith("dataforseo:backlinks."))
    return settleLlmCost(null, backlinkCallMicros(limit ?? 0));
  else if (tool.startsWith("dataforseo:serp."))
    providerMicros = 2000 * Math.ceil((number(input.depth) ?? 10) / 10);
  else if (tool === "dataforseo:on_page.lighthouse.live.json")
    providerMicros = 5000;

  return settleLlmCost(null, withMarkup(providerMicros));
}

function normalize(value: WarehouseValue): WarehouseValue {
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, entry]) => [key, normalize(entry)]),
    );
  }
  return value;
}

export function cacheKey(tool: string, input: WarehouseRow) {
  return JSON.stringify([tool, normalize(input)]);
}

export function cacheExpiresAt(tool: string, fetchedAt: number) {
  const daily =
    [
      "serper:search",
      "serper:maps",
      "dataforseo:on_page.lighthouse.live.json",
    ].includes(tool) || tool.startsWith("dataforseo:serp.");
  const days = daily
    ? 1
    : tool === "dataforseo:labs.serp_competitors.live"
      ? 3
      : 7;
  return fetchedAt + days * 86_400_000;
}

type ResearchResponse = ToolRun | { output: WarehouseValue };

export function researchTools(
  call: (tool: string, input: WarehouseRow) => Promise<ResearchResponse>,
) {
  const requests = new Map<
    string,
    { result: Promise<ResearchResponse>; expiresAt: number }
  >();
  const usage: {
    tool: string;
    run: string;
    billedMicros: number;
    estimated?: true;
  }[] = [];

  const warnings: { tool: string; input: WarehouseRow; message: string }[] = [];
  let delivered = false;

  async function attempt<T>(
    tool: string,
    input: WarehouseRow,
    work: () => Promise<T>,
  ) {
    try {
      return await work();
    } catch (error) {
      warnings.push({
        tool,
        input,
        message:
          error instanceof Error ? error.message : "Research request failed",
      });
      return null;
    }
  }

  async function lookup(tool: string, input: WarehouseRow) {
    const key = cacheKey(tool, input);
    const cached = requests.get(key);
    if (cached && cached.expiresAt > Date.now())
      return (await cached.result).output;
    const entry = {
      expiresAt: Infinity,
      result: call(tool, input)
        .then((result) => {
          entry.expiresAt = cacheExpiresAt(tool, Date.now());
          if ("run" in result) {
            const cost = researchToolCost(tool, input, result);
            usage.push({
              tool,
              run: result.run,
              billedMicros: cost.billedMicros,
              ...(cost.estimated ? { estimated: true as const } : {}),
            });
          }
          validateToolOutput(tool, result.output);
          delivered = true;
          return result;
        })
        .catch((error) => {
          if (requests.get(key) === entry) requests.delete(key);
          throw error;
        }),
    };
    requests.set(key, entry);
    return (await entry.result).output;
  }

  async function dfs(tool: string, input: WarehouseRow) {
    return dataForSeo(await lookup(`dataforseo:${tool}.live`, input));
  }

  const tryDfs = (tool: string, input: WarehouseRow) =>
    attempt(tool, input, () => dfs(tool, input));

  return {
    lookup,
    dfs,
    tryDfs,
    attempt,
    warnings,
    requireResults(hasStoredResults = false) {
      if (!delivered && !hasStoredResults && warnings[0])
        throw new Error(warnings[0].message);
    },
    async dfsRows(
      tool: string,
      input: WarehouseRow,
      totalLimit: number,
      pageLimit: number,
      noveltyKeys?: (row: WarehouseRow) => (string | null)[],
    ) {
      const items: WarehouseRow[] = [];
      const seen = new Set<string>();
      for (let offset = 0; offset < totalLimit; offset += pageLimit) {
        const limit = Math.min(pageLimit, totalLimit - offset);
        const result = await tryDfs(tool, { ...input, limit, offset });
        // Keep the successful prefix. The failed page can be retried with the same offsets.
        if (!result) break;
        const page = records(result.items).slice(0, limit);
        items.push(...page);
        const total = number(result.total_count);
        if (page.length < limit || (total !== null && items.length >= total))
          break;
        if (noveltyKeys) {
          const previous = seen.size;
          for (const item of page) {
            for (const key of noveltyKeys(item)) {
              if (key) seen.add(key);
            }
          }
          if (seen.size - previous < limit / 10) break;
        }
      }
      return items;
    },
    usage,
  };
}
export type ResearchTools = ReturnType<typeof researchTools>;
