import { query } from "@graphed/cloud-sdk";
import { id, projectInput, type WriterContext } from "../inputs.js";
import { readRuns } from "../run-history.js";
import type { toolCalls } from "../tables.js";

type ToolRow = Omit<
  typeof toolCalls.$inferSelect,
  "billedMicros" | "estimatedMicros"
> & { billedMicros: string | null; estimatedMicros: string };

export default query(
  { input: projectInput.extend({ runId: id }) },
  async (input, ctx: WriterContext) => {
    const projectId = input.projectId ?? ctx.settings.projectId;
    const [rows, tools] = await Promise.all([
      readRuns(ctx.sql, projectId, input.runId, 201),
      ctx.sql<ToolRow>`
      SELECT id, project_id AS "projectId", run_id AS "runId", tool, estimated_micros::text AS "estimatedMicros",
        billed_micros::text AS "billedMicros", tool_run_id AS "toolRunId", estimated, status, called_at::text AS "calledAt"
      FROM "seo-writer".tool_calls WHERE project_id = ${projectId} AND run_id = ${input.runId} ORDER BY called_at, id
    `,
    ]);
    const primary = rows.find(({ kind }) => kind === "daily") ?? rows[0];
    return {
      runId: input.runId,
      status: primary?.status ?? null,
      runs: rows.reverse(),
      tools: tools.map((row) => ({
        ...row,
        estimatedMicros: Number(row.estimatedMicros),
        billedMicros:
          row.billedMicros === null ? null : Number(row.billedMicros),
      })),
    };
  },
);
