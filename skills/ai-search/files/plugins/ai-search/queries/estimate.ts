import { query } from "@graphed/cloud-sdk";
import { estimate, microsPerCredit, setupEstimates } from "../budget.js";
import { estimateInput, type AiSearchContext } from "../inputs.js";
import { getProject } from "../projects.js";
import { spentToday } from "../usage-storage.js";

export default query(
  { input: estimateInput },
  async (input, ctx: AiSearchContext) => {
    const [project, [count], micros] = await Promise.all([
      getProject(ctx.sql, ctx.settings, input.projectId),
      ctx.sql<{
        count: number;
      }>`SELECT count(*)::int AS count FROM "ai-search".prompts
      WHERE project_id = ${input.projectId} AND active AND removed_at IS NULL`,
      spentToday(ctx.sql, input.projectId),
    ]);
    return {
      ...estimate(
        input.prompts ?? count?.count ?? 0,
        input.engines ?? project.engines,
        project.dailyCreditLimit,
        micros / microsPerCredit,
      ),
      setup: setupEstimates,
    };
  },
);
