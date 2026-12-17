import { query } from "@graphed/cloud-sdk";
import { z } from "zod";
import { defaultProjectId, entityId, type AiSearchContext } from "../inputs.js";

export default query(
  { input: z.strictObject({ attempt: entityId }) },
  async ({ attempt }, { sql }: Pick<AiSearchContext, "sql">) => {
    const [saved] = await sql<{
      runId: string | null;
      status: string | null;
      result: string | null;
    }>`
      SELECT setup.run_id AS "runId", CASE WHEN run.status IN ('pending', 'running')
        AND run.created_at <= now() - interval '2 hours' THEN 'failed'
        ELSE run.status::text END AS status,
        coalesce(
          setup.state->'result',
          jsonb_build_object('runId', checks.run_id, 'answered', checks.summary->'answered')
        )::text AS result
      FROM "ai-search".setup AS setup
      LEFT JOIN workflow.workflow_runs AS run ON run.id = setup.run_id
      LEFT JOIN "ai-search".checks AS checks ON checks.run_id = setup.run_id
        AND checks.project_id = ${defaultProjectId} AND checks.completed_at IS NOT NULL
      WHERE setup.id = 'install' AND coalesce(setup.state->>'consumedAttempt', setup.state->>'pending') = ${attempt}
    `;
    if (saved && !saved.runId) return { status: "waiting" };
    if (saved?.status === "pending" || saved?.status === "running")
      return { status: "running" };
    if (saved?.status !== "completed") return { status: "unavailable" };
    return {
      status: "completed",
      result: z.json().parse(JSON.parse(saved.result ?? "null")),
    };
  },
);
