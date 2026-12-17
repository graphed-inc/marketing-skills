import { withStepContext } from "@graphed/cloud-sdk";
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { getWorkflowMetadata } from "workflow";
import { toolCalls } from "../tables.js";
import { deliveryFailure } from "../tool-error.js";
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
  await withStepContext(async ({ db, tools, log }) => {
    const calls = await db
      .select({ id: toolCalls.id, toolRunId: toolCalls.toolRunId })
      .from(toolCalls)
      .where(
        and(eq(toolCalls.runId, workflowRunId), eq(toolCalls.estimated, true)),
      );
    const [billing] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(toolCalls)
      .where(
        and(
          eq(toolCalls.runId, workflowRunId),
          eq(toolCalls.estimated, false),
          isNotNull(toolCalls.billedMicros),
          isNull(toolCalls.reconciledAt),
        ),
      );
    let settled = 0;
    for (const { id, toolRunId } of calls) {
      if (!toolRunId) continue;
      const billedMicros = await tools
        .run(toolRunId)
        .status()
        .then(
          (status) => (status.status === "ready" ? status.billedMicros : null),
          (error) => {
            const delivery = deliveryFailure(error);
            if (delivery?.receipt.run === toolRunId)
              return delivery.receipt.billedMicros;
            log.warn("Could not read billing for tool run", toolRunId, error);
            return null;
          },
        );
      if (billedMicros === null) continue;
      const updated = await db
        .update(toolCalls)
        .set({
          billedMicros,
          estimated: false,
          reconciledAt: new Date().toISOString(),
        })
        .where(and(eq(toolCalls.id, id), eq(toolCalls.estimated, true)))
        .returning({ id: toolCalls.id });
      settled += updated.length;
    }
    log.info("Tool billing reconciliation", {
      billedAtCall: billing?.count ?? 0,
      checked: calls.length,
      settled,
      pending: calls.length - settled,
    });
  });
}
