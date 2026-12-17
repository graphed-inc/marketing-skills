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
      FROM "outbound".tool_calls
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
        UPDATE "outbound".tool_calls
        SET billed_micros = ${charge}::bigint, estimated = false
        WHERE id = ${id} AND estimated
      `;
    }
    await sql`
      UPDATE "outbound".drafts AS draft
      SET billed_micros = totals.micros, estimated = totals.estimated
      FROM (
        SELECT first.result->>'draftId' AS draft_id,
          (first.billed_micros + coalesce(repair.billed_micros, 0)) AS micros,
          (first.estimated OR coalesce(repair.estimated, false)) AS estimated
        FROM "outbound".tool_calls AS first
        LEFT JOIN "outbound".tool_calls AS repair ON repair.id = first.id || ':repair'
        WHERE first.run_id = ${workflowRunId} AND first.result->>'draftId' IS NOT NULL
      ) AS totals
      WHERE draft.id = totals.draft_id AND draft.estimated
    `;
  });
}
