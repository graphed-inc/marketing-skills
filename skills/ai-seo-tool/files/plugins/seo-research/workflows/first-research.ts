import { withStepContext, type StepContext } from "@graphed/cloud-sdk";
import { FatalError, getWorkflowMetadata } from "workflow";
import type { z } from "zod";
import { defaultProjectId, type SeoSettings } from "../inputs.js";
import { competitorDomains } from "../market.js";
import { getProject } from "../projects.js";
import {
  canOpenSeoWorkspace,
  firstResearchScope,
  type researchRunInput,
} from "../setup-shared.js";
import { claimSetupRun, readSetup } from "../setup-storage.js";
import { collectSiteOverview } from "./site-overview.js";
import { collectKeywordGap } from "./keyword-gap.js";
import { readProject } from "./settings.js";
import { reconcileBilling } from "./reconcile-billing.js";

async function claimResearch(attempt: string) {
  "use step";
  return withStepContext(async ({ sql }) => {
    try {
      await claimSetupRun(
        sql,
        "research",
        attempt,
        getWorkflowMetadata().workflowRunId,
      );
    } catch (error) {
      throw new FatalError(
        error instanceof Error
          ? error.message
          : "Unable to start first research",
      );
    }
  });
}

async function checkWorkspaceResearch(projectId: string) {
  "use step";
  await withStepContext(async ({ sql, settings }: StepContext<SeoSettings>) => {
    if (!canOpenSeoWorkspace(await readSetup(sql, settings)))
      throw new FatalError("Complete setup before starting workspace research");
    const project = await getProject(sql, settings, projectId);
    if (!competitorDomains(project.domain, project.competitors).length)
      throw new FatalError(
        "Add a competitor in Project settings before running research",
      );
  });
}

export async function firstResearch(input: z.output<typeof researchRunInput>) {
  "use workflow";
  try {
    if (input.confirmed !== true)
      throw new FatalError("Confirm the estimated cost first");
    const projectId = "attempt" in input ? defaultProjectId : input.projectId;
    if ("attempt" in input) await claimResearch(input.attempt);
    else await checkWorkspaceResearch(projectId);
    const project = await readProject(projectId);
    let scope: ReturnType<typeof firstResearchScope>;
    try {
      scope = firstResearchScope(project, input);
    } catch (error) {
      throw new FatalError(
        error instanceof Error ? error.message : "Invalid research scope",
      );
    }
    const minVolume = 50;
    await collectSiteOverview({ projectId }, minVolume);
    return await collectKeywordGap({ projectId, minVolume, ...scope }, true);
  } finally {
    await reconcileBilling();
  }
}
