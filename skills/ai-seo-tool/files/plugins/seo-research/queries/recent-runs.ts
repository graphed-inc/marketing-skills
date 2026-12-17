import { query } from "@graphed/cloud-sdk";
import { projectInput, type SeoContext } from "../inputs.js";
import { getProject } from "../projects.js";
import { readReports, reportFilters } from "../reports.js";

export default query(
  { input: projectInput.extend(reportFilters) },
  async (input, ctx: SeoContext) => {
    await getProject(ctx.sql, ctx.settings, input.projectId);
    const results = await readReports(ctx.sql, input);
    const runs = new Set<string>();
    return results.flatMap(({ runId, kind, completedAt, status }) => {
      if (runs.has(runId)) return [];
      runs.add(runId);
      return [{ runId, kind, completedAt, status }];
    });
  },
);
