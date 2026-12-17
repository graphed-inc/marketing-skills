import { readOversizedResult } from "../tool-error.js";
import { withStepContext } from "@graphed/cloud-sdk";

export async function reconcileBilling(attempt: string) {
  try {
    await reconcileBillingStep(attempt);
  } catch (error) {
    console.warn("Could not reconcile tool billing", error);
  }
}

async function reconcileBillingStep(attempt: string) {
  "use step";
  await withStepContext(async ({ sql, tools, log }) => {
    const calls = await sql<{ id: string; toolRunId: string }>`
      SELECT run_id AS id,
        coalesce(tool_run_id, CASE WHEN status = 'completed' THEN run_id END) AS "toolRunId"
      FROM "dashboard".tool_calls
      WHERE attempt = ${attempt} AND estimated
        AND (tool_run_id IS NOT NULL OR status = 'completed')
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
        UPDATE "dashboard".tool_calls
        SET billed_micros = ${charge}::bigint, estimated = false
        WHERE run_id = ${id} AND estimated
      `;
    }
  });
}
