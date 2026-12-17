import { progress } from "@graphed/cloud-sdk";
import { backlinkRowCap, type backlinksInput } from "../inputs.js";
import type { z } from "zod";
import { readProject } from "./settings.js";
import { cachedToolCall } from "./paid-tools.js";
import { saveReport } from "./storage.js";
import { competitorDomains } from "../market.js";
import {
  backlinkPageSize,
  records,
  researchTools,
  string,
} from "../tool-results.js";
import { reconcileBilling } from "./reconcile-billing.js";

function monthsAgo(today: Date, months: number) {
  const date = new Date(today);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() - months);
  const end = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0),
  );
  date.setUTCDate(Math.min(day, end.getUTCDate()));
  return date.toISOString().slice(0, 10);
}

export async function backlinksOverview(
  request: z.output<typeof backlinksInput>,
) {
  "use workflow";
  try {
    return await collectBacklinksOverview(request);
  } finally {
    await reconcileBilling();
  }
}

async function collectBacklinksOverview(
  request: z.output<typeof backlinksInput>,
) {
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
  const { domain: target } = input;
  const today = new Date();
  await progress({
    message: "Reading backlink summaries, referring domains, and history",
  });
  const [
    summary,
    backlinks,
    referringDomains,
    anchors,
    pages,
    history,
    newLost,
    ...compare
  ] = await Promise.all([
    research.tryDfs("backlinks.summary", { target }),
    research.dfsRows(
      "backlinks.backlinks",
      {
        target,
        mode: "one_per_domain",
        order_by: ["rank,desc"],
        backlinks_status_type: "live",
      },
      input.maxRows,
      backlinkPageSize,
      (row) => [string(row.domain_from)],
    ),
    research.dfsRows(
      "backlinks.referring_domains",
      {
        target,
        order_by: ["rank,desc"],
      },
      input.maxRows,
      backlinkPageSize,
      (row) => [string(row.domain)],
    ),
    research.dfsRows(
      "backlinks.anchors",
      {
        target,
        order_by: ["backlinks,desc"],
      },
      input.maxRows,
      backlinkPageSize,
      (row) => [string(row.anchor)],
    ),
    research.dfsRows(
      "backlinks.domain_pages_summary",
      {
        target,
        order_by: ["referring_domains,desc"],
      },
      input.maxRows,
      backlinkPageSize,
      (row) => [string(row.url)],
    ),
    research.tryDfs("backlinks.history", {
      target,
      date_from: monthsAgo(today, 24),
    }),
    research.tryDfs("backlinks.timeseries_new_lost_summary", {
      target,
      date_from: monthsAgo(today, 12),
      date_to: today.toISOString().slice(0, 10),
      group_range: "month",
    }),
    ...competitorDomains(target, input.competitors).map((target) =>
      research.tryDfs("backlinks.summary", { target }),
    ),
  ]);
  research.requireResults();
  return saveReport("backlinks", input, {
    domain: target,
    summary,
    compare: compare.filter((row) => row !== null),
    backlinks,
    referringDomains,
    anchors,
    pages,
    history: records(history?.items),
    newLost: records(newLost?.items),
    ...(research.warnings.length ? { warnings: research.warnings } : {}),
    usage: research.usage,
  });
}
