import { action } from "@graphed/cloud-sdk";
import { itemInput, type WriterContext } from "../inputs.js";

export default action(
  { input: itemInput, confirm: true },
  async (input, ctx: Pick<WriterContext, "settings" | "sql">) => {
    const projectId = input.projectId ?? ctx.settings.projectId;
    const [row] = await ctx.sql<{ id: string }>`
    UPDATE "seo-writer".queue SET removed_at = now(), updated_at = now(), active_run = NULL
    WHERE project_id = ${projectId} AND id = ${input.itemId} AND removed_at IS NULL
      AND (active_run IS NULL OR updated_at < now() - interval '1 hour'
        OR active_run IN (
          SELECT r.id FROM "seo-writer".runs AS r
          JOIN workflow.workflow_runs AS run ON run.id = r.run_id
          WHERE run.status IN ('completed', 'failed', 'cancelled')
        ))
    RETURNING id
  `;
    if (!row) throw new Error("Queue item is missing or has a Run in progress");
    return { itemId: row.id };
  },
);
