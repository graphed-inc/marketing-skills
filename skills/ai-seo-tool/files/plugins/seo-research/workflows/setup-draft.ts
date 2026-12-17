import { oversizedResult } from "../tool-error.js";
import { FatalError, getWorkflowMetadata } from "workflow";
import { withStepContext, type LlmRequest } from "@graphed/cloud-sdk";
import type { z } from "zod";
import { estimateRequestMicros, settleLlmCost } from "../ai-cost.js";
import { defaultProjectId } from "../inputs.js";
import { homepageText } from "../crawl.js";
import { draftBusiness, type draftSetupInput } from "../setup.js";
import { claimSetupRun, saveSetupResult } from "../setup-storage.js";
import { reconcileBilling } from "./reconcile-billing.js";

async function readHomepage(domain: string) {
  "use step";
  return withStepContext(({ tools }) =>
    homepageText(domain, tools.fetch.public),
  );
}

async function deliverDraft(request: LlmRequest) {
  "use step";
  return withStepContext(async ({ tools }) => {
    try {
      return { result: await tools.llm(request) };
    } catch (error) {
      // The workflow error serializer drops custom properties from Error.
      const oversized = oversizedResult.safeParse(error);
      if (!oversized.success) throw error;
      return { oversized: oversized.data };
    }
  });
}

export async function draftSetup(input: z.output<typeof draftSetupInput>) {
  "use workflow";
  try {
    await claimDraft(input);
    const homepage = await readHomepage(input.domain);
    const draft = await draftBusiness(
      input.domain,
      async () => homepage,
      async (request) => {
        const delivery = await deliverDraft(request);
        const receipt = delivery.oversized ?? delivery.result;
        await recordDraftCost(request, receipt.run, receipt.billedMicros);
        if (delivery.oversized) throw delivery.oversized;
        return delivery.result;
      },
      `seo-research:setup-draft:${input.attempt}`,
    );
    await saveDraft(draft);
    return draft;
  } finally {
    await reconcileBilling();
  }
}

async function claimDraft(input: z.output<typeof draftSetupInput>) {
  "use step";
  await withStepContext(async ({ sql, progress }) => {
    try {
      await claimSetupRun(
        sql,
        "draft",
        input.attempt,
        getWorkflowMetadata().workflowRunId,
        input.domain,
      );
    } catch (error) {
      throw new FatalError(
        error instanceof Error ? error.message : "Unable to start setup",
      );
    }
    await progress({
      message: "Reading the home page and drafting business details",
    });
  });
}

async function saveDraft(draft: Awaited<ReturnType<typeof draftBusiness>>) {
  "use step";
  await withStepContext(({ sql }) =>
    saveSetupResult(sql, getWorkflowMetadata().workflowRunId, draft),
  );
}

async function recordDraftCost(
  request: LlmRequest,
  toolRunId: string,
  reportedMicros: number | null,
) {
  "use step";
  const { workflowRunId } = getWorkflowMetadata();
  const cost = settleLlmCost(reportedMicros, estimateRequestMicros(request));
  await withStepContext(async ({ sql }) => {
    await sql`
      INSERT INTO tool_calls (tool_run_id, run_id, project_id, tool, billed_micros, estimated)
      VALUES (${toolRunId}, ${workflowRunId}, ${defaultProjectId}, 'llm:setup-draft', ${cost.billedMicros}::bigint, ${cost.estimated})
      ON CONFLICT (tool_run_id) DO NOTHING
    `;
  });
}
