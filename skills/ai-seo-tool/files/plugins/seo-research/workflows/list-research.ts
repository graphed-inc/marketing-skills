import { progress } from "@graphed/cloud-sdk";
import { FatalError } from "workflow";
import type { z } from "zod";
import { listRefreshKeywordCap, type listInput } from "../lists-shared.js";
import { keywordBatchSize, keywordRows } from "../keywords.js";
import { labsMarket } from "../market.js";
import { number, records, researchTools, string } from "../tool-results.js";
import { cachedToolCall } from "./paid-tools.js";
import { listWorkInput, saveListMetrics } from "./lists-storage.js";
import { saveReport } from "./storage.js";
import { reconcileBilling } from "./reconcile-billing.js";

export async function refreshList(input: z.output<typeof listInput>) {
  "use workflow";
  try {
    const project = await listWorkInput(input);
    const research = researchTools((tool, params) =>
      cachedToolCall(input.projectId, tool, params),
    );
    // Use volume to pick the capped set and keyword order for stable batch keys.
    const keywords = [...project.keywords]
      .sort(
        (a, b) =>
          (b.volume ?? -Infinity) - (a.volume ?? -Infinity) ||
          a.keyword.localeCompare(b.keyword),
      )
      .slice(0, listRefreshKeywordCap)
      .map(({ keyword }) => keyword)
      .sort((a, b) => a.localeCompare(b));
    const skipped = project.keywords.length - keywords.length;
    const warnings: { keywords: string[]; message: string }[] = [];
    const scope = { ...input, domain: project.domain };
    let refreshed = 0;
    let failed = 0;
    for (let start = 0; start < keywords.length; start += keywordBatchSize) {
      const batch = keywords.slice(start, start + keywordBatchSize);
      const result = await research
        .dfs("labs.keyword_overview", {
          keywords: batch,
          ...labsMarket(project),
        })
        .catch((error) => {
          warnings.push({
            keywords: batch,
            message:
              error instanceof Error ? error.message : "Keyword refresh failed",
          });
          failed += batch.length;
          return null;
        });
      if (result) {
        const metrics = keywordRows(records(result.items));
        const saved = await saveListMetrics(scope, metrics, skipped, true);
        refreshed += saved.refreshed;
      }
      await progress({
        message: `Refreshed ${refreshed} keywords · ${failed} failed`,
        checked: start + batch.length,
        total: keywords.length,
        refreshed,
        failed,
        skipped,
      });
    }
    const allFailed = failed > 0 && failed === keywords.length;
    const summary = await saveReport("refresh-list", scope, {
      refreshed,
      failed,
      skipped,
      warnings,
      ...(allFailed ? { status: "failed" } : {}),
    });
    if (allFailed)
      throw new FatalError(
        `${failed} keywords couldn’t be refreshed. Refresh again to retry them. ${warnings[0]?.message}`,
      );
    return summary;
  } finally {
    await reconcileBilling();
  }
}

export async function discoverListCompetitors(
  input: z.output<typeof listInput>,
) {
  "use workflow";
  try {
    return await collectDiscoverListCompetitors(input);
  } finally {
    await reconcileBilling();
  }
}

async function collectDiscoverListCompetitors(
  input: z.output<typeof listInput>,
) {
  const project = await listWorkInput(input);
  const research = researchTools((tool, params) =>
    cachedToolCall(input.projectId, tool, params),
  );
  const keywords = [...project.keywords]
    .sort((a, b) => (b.volume ?? -1) - (a.volume ?? -1))
    .slice(0, 200)
    .map(({ keyword }) => keyword);
  await progress({ message: "Finding competitors for saved keywords" });
  const result = keywords.length
    ? await research.dfs("labs.serp_competitors", {
        keywords,
        ...labsMarket(project),
        limit: 100,
      })
    : {};
  return saveReport(
    "list-competitors",
    { ...input, domain: project.domain },
    {
      keywords: keywords.length,
      domains: records(result.items).map((row) => ({
        domain: string(row.domain),
        keywords: number(row.keywords_count),
        avgPos: number(row.avg_position),
        trafficEstimate: number(row.etv),
        visibility: number(row.visibility),
      })),
      usage: research.usage,
    },
  );
}
