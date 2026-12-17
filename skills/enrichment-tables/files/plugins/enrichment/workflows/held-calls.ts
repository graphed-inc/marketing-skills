import { withStepContext } from "@graphed/cloud-sdk";
import { z } from "zod";
import { readOversizedResult } from "../tool-error.js";

const pendingError = z.object({
  name: z.literal("ToolPendingError"),
  run: z.string().min(1),
});

/**
 * A slow call suspends its step until the provider finishes. Save its run on
 * the reservation first: cancelling the workflow skips every later step.
 */
export async function savePendingRun<T>(key: string, invoke: () => Promise<T>) {
  try {
    return await invoke();
  } catch (error) {
    const pending = pendingError.safeParse(error);
    if (pending.success) {
      const { run } = pending.data;
      await withStepContext(
        ({ sql }) => sql`
          UPDATE "enrichment".tool_calls SET tool_run_id = ${run}
          WHERE attempt_key = ${key} AND status = 'reserved' AND tool_run_id IS NULL
        `,
      ).catch((error) =>
        console.warn("Could not save the pending tool run", run, error),
      );
    }
    throw error;
  }
}

/**
 * Settle calls whose workflow ended before it could, so they stop holding
 * their whole estimate against the daily limit. Read the real charge when the
 * run is known. Otherwise the call may have run, so count its estimate.
 */
export async function settleEndedRuns() {
  try {
    await settleEndedRunsStep();
  } catch (error) {
    console.warn("Could not settle calls from ended runs", error);
  }
}

async function settleEndedRunsStep() {
  "use step";
  await withStepContext(async ({ sql, tools, log }) => {
    const calls = await sql<{ id: string; toolRunId: string | null }>`
      SELECT call.attempt_key AS id, call.tool_run_id AS "toolRunId"
      FROM "enrichment".tool_calls AS call
      JOIN workflow.workflow_runs AS run ON run.id = call.run_id
      WHERE call.status = 'reserved'
        AND run.status IN ('completed', 'failed', 'cancelled')
        AND (call.tool_run_id IS NOT NULL OR call.created_at < now() - interval '1 minute')
      ORDER BY call.created_at DESC
    `;
    /** The run's charge, null when it has none, or undefined when not known yet. */
    async function readCharge({ toolRunId }: (typeof calls)[number]) {
      if (!toolRunId) return null;
      const status = await tools
        .run(toolRunId)
        .status()
        .catch((error) => {
          const receipt = readOversizedResult(error);
          if (receipt?.run === toolRunId)
            return { status: "ready" as const, ...receipt };
          log.warn("Could not read billing for tool run", toolRunId, error);
          return null;
        });
      if (!status || status.status === "pending") return undefined;
      if (status.status !== "ready") return null;
      // The price can arrive after the result.
      return status.billedMicros ?? undefined;
    }

    const stopAt = Date.now() + 20_000;
    // Check every call: a newer one that can't settle yet must not block the rest.
    for (let start = 0; start < calls.length; start += 20) {
      if (Date.now() > stopAt) break;
      const page = await Promise.all(
        calls
          .slice(start, start + 20)
          .map(async (call) => ({ ...call, charge: await readCharge(call) })),
      );
      for (const { id, charge } of page) {
        // Not known yet, so a later run checks again.
        if (charge === undefined) continue;
        await sql`
          WITH settled AS (
            UPDATE "enrichment".tool_calls
            SET status = 'failed', estimated = ${charge === null},
              billed_micros = coalesce(${charge}::bigint, estimated_micros),
              error = 'The run ended before this call finished.'
            WHERE attempt_key = ${id} AND status = 'reserved'
            RETURNING attempt_key, run_id, billed_micros
          )
          UPDATE "enrichment".cells AS cell
          SET billed_micros = cell.billed_micros + settled.billed_micros
          FROM settled
          WHERE cell.run_id = settled.run_id AND
            cell.attempt_key = split_part(settled.attempt_key, ':', 1)
        `;
      }
    }
  });
}
