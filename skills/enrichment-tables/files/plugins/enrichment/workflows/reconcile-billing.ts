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
    const calls = await sql<{
      id: string;
      toolRunId: string;
      billedMicros: string;
    }>`
      SELECT attempt_key AS id, tool_run_id AS "toolRunId", coalesce(billed_micros, 0)::text AS "billedMicros"
      FROM "enrichment".tool_calls
      WHERE run_id = ${workflowRunId} AND estimated AND tool_run_id IS NOT NULL
    `;
    for (const { id, toolRunId, billedMicros } of calls) {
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
        WITH settled AS (
          UPDATE "enrichment".tool_calls
          SET billed_micros = ${charge}::bigint, estimated = false
          WHERE attempt_key = ${id} AND estimated
          RETURNING attempt_key, run_id
        )
        UPDATE "enrichment".cells AS cell
        SET billed_micros = cell.billed_micros + ${charge}::bigint - ${billedMicros}::bigint
        FROM settled
        WHERE cell.run_id = settled.run_id AND
          cell.attempt_key = split_part(settled.attempt_key, ':', 1)
      `;
    }
  });
}
