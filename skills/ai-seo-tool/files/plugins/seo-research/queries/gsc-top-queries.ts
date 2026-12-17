import { getProject } from "../projects.js";
import { query } from "@graphed/cloud-sdk";
import { searchConsoleInput, type SeoContext } from "../inputs.js";
import { topQueries } from "../search-console.js";

export default query(
  { input: searchConsoleInput },
  async (input, ctx: SeoContext) =>
    topQueries(ctx.tools.warehouse, {
      ...input,
      ...await getProject(ctx.sql, ctx.settings, input.projectId),
    }),
);
