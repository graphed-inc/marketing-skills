import { oversizedResult } from "../tool-error.js";
import { withStepContext } from "@graphed/cloud-sdk";
import { getWorkflowMetadata } from "workflow";

export async function reconcileBilling() {
  try {
    await reconcileBillingStep();
  } catch (error) {
    console.warn("Could not reconcile tool billing", error);
  }
}

async function reconcileBillingStep() {
  "use step";
  const { workflowRunId } = getWorkflowMetadata();
  await withStepContext(async ({ sql, tools, log }) => {
    const calls = await sql<{ id: string; toolRunId: string }>`
      SELECT tool_run_id AS id, tool_run_id AS "toolRunId"
      FROM "seo-research".tool_calls
      WHERE run_id = ${workflowRunId} AND estimated
    `;
    for (const { id, toolRunId } of calls) {
      const billedMicros = await tools
        .run(toolRunId)
        .status()
        .then(
          (status) => (status.status === "ready" ? status.billedMicros : null),
          (error) => {
            const oversized = oversizedResult.safeParse(error);
            if (oversized.success && oversized.data.run === toolRunId)
              return oversized.data.billedMicros;
            log.warn("Could not read billing for tool run", toolRunId, error);
            return null;
          },
        );
      if (billedMicros === null) continue;
      await sql`
        UPDATE "seo-research".tool_calls
        SET billed_micros = ${billedMicros}::bigint, estimated = false
        WHERE tool_run_id = ${id} AND estimated
      `;
    }
  });
}
