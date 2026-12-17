import { query } from "@graphed/cloud-sdk";
import { z } from "zod";
import { entityId, type SeoContext } from "../inputs.js";

export default query(
  { input: z.strictObject({ attempt: entityId }) },
  async ({ attempt }, { sql }: Pick<SeoContext, "sql">) => {
    const [saved] = await sql<{
      runId: string | null;
      status: string | null;
      result: string | null;
    }>`
      SELECT setup.run_id AS "runId", run.status::text AS status,
        (setup.state->'result')::text AS result
      FROM "seo-research".setup AS setup
      LEFT JOIN workflow.workflow_runs AS run ON run.id = setup.run_id
      WHERE setup.id = 'install' AND setup.state->>'pending' = ${attempt}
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
