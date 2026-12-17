import { withStepContext } from "@graphed/cloud-sdk";
import { getWorkflowMetadata } from "workflow";
import { oversizedToolResult } from "../tool-error.js";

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
      SELECT id AS id, tool_run_id AS "toolRunId"
      FROM "seo-writer".tool_calls
      WHERE run_id = ${workflowRunId} AND estimated AND tool_run_id IS NOT NULL
    `;
    for (const { id, toolRunId } of calls) {
      const billedMicros = await tools
        .run(toolRunId)
        .status()
        .then((status) =>
          status.status === "ready" ? status.billedMicros : null,
        )
        .catch((error) => {
          const oversized =
            typeof error === "object" && oversizedToolResult(error);
          if (oversized && oversized.run === toolRunId)
            return oversized.billedMicros;
          log.warn("Could not read billing for tool run", toolRunId, error);
          return null;
        });
      if (billedMicros === null) continue;
      await sql`
        UPDATE "seo-writer".tool_calls
        SET billed_micros = ${billedMicros}::bigint, estimated = false
        WHERE id = ${id} AND estimated
      `;
    }
  });
}
