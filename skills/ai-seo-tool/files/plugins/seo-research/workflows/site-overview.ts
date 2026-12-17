import { progress } from "@graphed/cloud-sdk";
import type { overviewInput } from "../inputs.js";
import type { z } from "zod";
import { readProject } from "./settings.js";
import { cachedToolCall } from "./paid-tools.js";
import { saveReport } from "./storage.js";
import { rankedKeywords, relevantPageSize } from "../keywords.js";
import { configuredMarket, labsMarket } from "../market.js";
import {
  number,
  record,
  records,
  string,
  researchTools,
} from "../tool-results.js";
import { reconcileBilling } from "./reconcile-billing.js";

export async function siteOverview(request: z.output<typeof overviewInput>) {
  "use workflow";
  try {
    return await collectSiteOverview(request);
  } finally {
    await reconcileBilling();
  }
}

export async function collectSiteOverview(
  request: z.output<typeof overviewInput>,
  minVolume = 0,
) {
  const settings = await readProject(request.projectId);
  const input = {
    ...request,
    ...configuredMarket(request, settings),
    domain: settings.domain,
  };
  const research = researchTools((tool, params) =>
    cachedToolCall(request.projectId, tool, params),
  );
  const { domain } = input;
  const target = { target: domain, ...labsMarket(input) };
  await progress({
    message: "Reading domain estimates, ranked keywords, and top pages",
  });
  const [overview, ranked, pages] = await Promise.all([
    research.tryDfs("labs.domain_rank_overview", target),
    rankedKeywords(research, domain, input, 1, minVolume),
    research.dfsRows(
      "labs.relevant_pages",
      {
        ...target,
        order_by: ["metrics.organic.etv,desc"],
      },
      300,
      relevantPageSize,
    ),
  ]);
  const organic = record(record(records(overview?.items)[0]?.metrics).organic);
  research.requireResults();
  return saveReport("site-overview", input, {
    domain,
    trafficEstimate: number(organic.etv),
    rankedKeywordCount: number(organic.count) ?? ranked.total,
    topKeywords: ranked.keywords,
    topPages: pages.map((row) => {
      const organic = record(record(row.metrics).organic);
      return {
        url: string(row.page_address),
        trafficEstimate: number(organic.etv),
        keywords: number(organic.count),
      };
    }),
    ...(research.warnings.length ? { warnings: research.warnings } : {}),
    usage: research.usage,
  });
}
