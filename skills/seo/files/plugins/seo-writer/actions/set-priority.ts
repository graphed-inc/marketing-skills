import { action } from "@graphed/cloud-sdk";
import { itemInput, priority, type WriterContext } from "../inputs.js";

export default action(
  {
    input: itemInput.extend({ priority }),
  },
  async (input, ctx: WriterContext) => {
    const [row] = await ctx.sql<{ itemId: string; priority: number }>`
    UPDATE "seo-writer".queue SET priority = ${input.priority}::int
    WHERE project_id = ${input.projectId ?? ctx.settings.projectId} AND id = ${input.itemId} AND removed_at IS NULL
    RETURNING id AS "itemId", priority
  `;
    if (!row) throw new Error("Queue item does not exist for this project");
    return row;
  },
);
