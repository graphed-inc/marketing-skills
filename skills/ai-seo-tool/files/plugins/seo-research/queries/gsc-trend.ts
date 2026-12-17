import { query } from "@graphed/cloud-sdk";
import { searchConsoleInput, type SeoContext } from "../inputs.js";
import { getProject } from "../projects.js";
import { searchTrend } from "../search-console.js";

export default query(
  { input: searchConsoleInput },
  async (input, ctx: SeoContext) => {
    const project = await getProject(ctx.sql, ctx.settings, input.projectId);
    return searchTrend(ctx.tools.warehouse, {
      ...input,
      ...project,
    });
  },
);
