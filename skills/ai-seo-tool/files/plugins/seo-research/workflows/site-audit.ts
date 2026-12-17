import { progress } from "@graphed/cloud-sdk";
import type { z } from "zod";
import {
  lighthousePagesPerProject,
  lighthouseResult,
  scheduledLighthouseRequestCap,
  type auditInput,
} from "../audit.js";
import type { Project } from "../projects.js";
import { researchTools } from "../tool-results.js";
import { crawl, saveAudit } from "./audit-storage.js";
import { cachedToolCall } from "./paid-tools.js";
import { auditProjects, readProject } from "./settings.js";
import { reconcileBilling } from "./reconcile-billing.js";

async function auditProject(
  project: Project,
  request: z.output<typeof auditInput>,
  budget?: { remaining: number },
) {
  const { id: projectId, domain } = project;
  const { maxPages, lighthouse } = request;
  await progress({ message: `Crawling ${project.name}` });
  const result = await crawl(domain, maxPages);
  const research = researchTools((tool, params) =>
    cachedToolCall(projectId, tool, params),
  );
  const top = [
    result.home,
    ...result.pages
      .filter((page) => page.status === 200 && page.final !== result.home)
      .sort((a, b) => b.inlinks - a.inlinks)
      .map(({ final }) => final),
  ];
  const urls = lighthouse
    ? [...new Set(top)].slice(0, lighthousePagesPerProject)
    : [];
  const selected = urls.slice(0, budget?.remaining ?? urls.length);
  if (budget) budget.remaining -= selected.length;
  const speed = [];
  for (const url of selected) {
    await progress({ message: `Running Lighthouse on ${url}` });
    try {
      speed.push(
        lighthouseResult(
          url,
          await research.lookup("dataforseo:on_page.lighthouse.live.json", {
            url,
            for_mobile: true,
            categories: ["performance"],
          }),
        ),
      );
    } catch (error) {
      speed.push({
        url,
        lighthouse: false,
        error: error instanceof Error ? error.message : "Lighthouse failed",
      });
    }
  }
  return saveAudit(
    { projectId, domain, maxPages, lighthouse },
    {
      ...result,
      domain,
      speed,
      ...(budget ? { skippedLighthouseUrls: urls.slice(selected.length) } : {}),
      usage: research.usage,
    },
  );
}

export async function siteAudit(input: z.output<typeof auditInput>) {
  "use workflow";
  try {
    if (input.projectId)
      // Await here so the final prices are read after the calls are saved.
      return await auditProject(await readProject(input.projectId), input);
    const projects = await auditProjects();
    const reports = [];
    const budget = { remaining: scheduledLighthouseRequestCap };
    for (const project of projects)
      reports.push({
        projectId: project.id,
        report: await auditProject(project, input, budget),
      });
    return { projects: reports };
  } finally {
    await reconcileBilling();
  }
}
