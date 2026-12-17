import { FatalError } from "workflow";
import { progress } from "@graphed/cloud-sdk";
import { backlinkRowCap, type linkGapInput } from "../inputs.js";
import type { z } from "zod";
import { readProject } from "./settings.js";
import { cachedToolCall } from "./paid-tools.js";
import { saveReport } from "./storage.js";
import { intersectionReferrers, linkGap } from "../gap.js";
import { competitorDomains } from "../market.js";
import { backlinkPageSize, researchTools } from "../tool-results.js";
import { reconcileBilling } from "./reconcile-billing.js";

export async function runLinkGap(request: z.output<typeof linkGapInput>) {
  "use workflow";
  try {
    return await collectRunLinkGap(request);
  } finally {
    await reconcileBilling();
  }
}

async function collectRunLinkGap(request: z.output<typeof linkGapInput>) {
  const settings = await readProject(request.projectId);
  const input = {
    ...request,
    maxRows: backlinkRowCap.parse(request.maxRows),
    domain: settings.domain,
    competitors: request.competitors ?? settings.competitors,
  };
  const research = researchTools((tool, params) =>
    cachedToolCall(request.projectId, tool, params),
  );
  const { domain } = input;
  const competitors = competitorDomains(domain, input.competitors);
  if (!competitors.length)
    throw new FatalError(
      "Supply at least one competitor distinct from the site",
    );
  await progress({ message: "Finding domains that link to competitors" });
  const intersect = (domains: string[]) =>
    research
      .dfsRows(
        "backlinks.domain_intersection",
        {
          targets: Object.fromEntries(
            domains.map((domain, i) => [String(i + 1), domain]),
          ),
          exclude_targets: [domain],
          order_by: ["1.rank,desc"],
        },
        input.maxRows,
        backlinkPageSize,
        intersectionReferrers,
      )
      .then((items) => ({ items }));
  const [all, ...singles] = await Promise.all([
    competitors.length > 1 ? intersect(competitors) : null,
    ...competitors.map((competitor) => intersect([competitor])),
  ]);
  research.requireResults();
  return saveReport("link-gap", input, {
    domain,
    competitors,
    rows: linkGap(competitors, singles, all),
    ...(research.warnings.length ? { warnings: research.warnings } : {}),
    usage: research.usage,
  });
}
