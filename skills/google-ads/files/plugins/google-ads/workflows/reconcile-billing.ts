import { readOversizedResult } from "../tool-error.js";
import { withStepContext } from "@graphed/cloud-sdk";
import { getWorkflowMetadata } from "workflow";
import { settleEndedRuns } from "./held-calls.js";

export async function reconcileBilling() {
  try {
    await reconcileBillingStep();
  } catch (error) {
    console.warn("Could not reconcile tool billing", error);
  }
  await settleEndedRuns();
}

async function reconcileBillingStep() {
  "use step";
  const { workflowRunId } = getWorkflowMetadata();
  await withStepContext(async ({ sql, tools, log }) => {
    const calls = await sql<{ id: string; toolRunId: string }>`
      SELECT id AS id, tool_run_id AS "toolRunId"
      FROM "google-ads".tool_calls
      WHERE run_id = ${workflowRunId} AND estimated AND tool_run_id IS NOT NULL
    `;
    for (const { id, toolRunId } of calls) {
      const charge = await tools
        .run(toolRunId)
        .status()
        .then(
          (status) => (status.status === "ready" ? status.billedMicros : null),
          (error) => {
            const receipt = readOversizedResult(error);
            if (receipt?.run === toolRunId) return receipt.billedMicros;
            log.warn("Could not read billing for tool run", toolRunId, error);
            return null;
          },
        );
      if (charge === null) continue;
      await sql`
        UPDATE "google-ads".tool_calls
        SET billed_micros = ${charge}::bigint, estimated = false
        WHERE id = ${id} AND estimated
      `;
    }
  });
}
