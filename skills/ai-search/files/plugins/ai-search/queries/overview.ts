import { query } from "@graphed/cloud-sdk";
import { historyInput, type AiSearchContext } from "../inputs.js";
import { overviewFromRollups } from "../overview-rollups.js";
import { readOverview } from "../overview-storage.js";
import { getProject } from "../projects.js";

export default query(
  { input: historyInput },
  async (input, ctx: Pick<AiSearchContext, "sql" | "settings">) => {
    const [project, rows] = await Promise.all([
      getProject(ctx.sql, ctx.settings, input.projectId),
      readOverview(ctx.sql, input),
    ]);
    return overviewFromRollups(project, input.days, input.engine, rows);
  },
);
