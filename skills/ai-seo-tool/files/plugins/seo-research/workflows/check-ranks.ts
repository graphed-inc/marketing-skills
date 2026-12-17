import { progress } from "@graphed/cloud-sdk";
import type { ranksInput } from "../inputs.js";
import type { Project } from "../projects.js";
import type { z } from "zod";
import { readProject, scheduledProjects } from "./settings.js";
import { readTracked } from "./read-tracked.js";
import { cachedToolCall } from "./paid-tools.js";
import { saveRanks, type Rank } from "./storage.js";
import { competitorDomains, matchesDomain } from "../market.js";
import { scheduledRankRequestCap } from "../rankings.js";
import { searchPage } from "../serp.js";
import { researchTools } from "../tool-results.js";
import { reconcileBilling } from "./reconcile-billing.js";

async function checkProject(
  project: Project,
  selected?: string[],
  budget?: { remaining: number },
) {
  const { id: projectId, domain, location, language } = project;
  const tracked = await readTracked(project, budget !== undefined);
  const keywords = selected
    ? tracked.filter((keyword) => selected.includes(keyword))
    : tracked;
  if (!keywords.length) return { projectId, ranks: [], usage: [] };
  const competitors = competitorDomains(domain, project.competitors);
  const input = {
    projectId,
    domain,
    location,
    language,
    keywords,
    competitors,
  };
  const research = researchTools((tool, params) =>
    cachedToolCall(projectId, tool, params),
  );
  const day = new Date().toISOString().slice(0, 10);
  const ranks: Rank[] = [];
  const errors: { keyword: string; message: string }[] = [];
  const skippedSecondPage: string[] = [];
  let checked = 0;
  for (const keyword of keywords) {
    if (budget?.remaining === 0) break;
    if (budget) budget.remaining--;
    checked++;
    try {
      const first = await searchPage(research, keyword, input, 1);
      let top = first;
      if (first.length >= 5) {
        if (budget?.remaining === 0) {
          // A first page alone cannot establish a tracked top-20 position.
          skippedSecondPage.push(keyword);
          break;
        }
        if (budget) budget.remaining--;
        top = [...first, ...(await searchPage(research, keyword, input, 2))];
      }
      const own = top.find((result) => matchesDomain(result.domain, domain));
      ranks.push({
        keyword,
        position: own?.position ?? null,
        url: own?.url ?? null,
        depth: 20,
        competitors: Object.fromEntries(
          competitors.map((competitor) => [
            competitor,
            top.find((result) => matchesDomain(result.domain, competitor))
              ?.position ?? null,
          ]),
        ),
        serp: top.map(({ domain, url, position }) => ({
          domain,
          url,
          position,
        })),
      });
    } catch (error) {
      errors.push({
        keyword,
        message: error instanceof Error ? error.message : "Rank check failed",
      });
    }
    await progress({
      message: `Checking ${project.name}`,
      checked,
      total: keywords.length,
    });
  }
  return saveRanks(input, {
    projectId,
    domain,
    location,
    language,
    day,
    ranks,
    errors,
    ...(budget
      ? { skippedKeywords: keywords.slice(checked), skippedSecondPage }
      : {}),
    usage: research.usage,
  });
}

export async function checkRanks(request: z.output<typeof ranksInput>) {
  "use workflow";
  try {
    if (request.projectId)
      // Await here so the final prices are read after the calls are saved.
      return await checkProject(
        await readProject(request.projectId),
        request.keywords,
      );
    const projects = await scheduledProjects();
    const results = [];
    const budget = { remaining: scheduledRankRequestCap };
    for (const project of projects)
      results.push(await checkProject(project, undefined, budget));
    return { projects: results, usage: results.flatMap(({ usage }) => usage) };
  } finally {
    await reconcileBilling();
  }
}
