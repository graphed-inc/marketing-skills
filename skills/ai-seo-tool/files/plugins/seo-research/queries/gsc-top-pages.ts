import { getProject } from "../projects.js";
import { query } from "@graphed/cloud-sdk";
import { searchConsoleInput, type SeoContext } from "../inputs.js";
import { topPages } from "../search-console.js";

export default query(
  { input: searchConsoleInput },
  async (input, ctx: SeoContext) =>
    topPages(ctx.tools.warehouse, {
      ...input,
      ...await getProject(ctx.sql, ctx.settings, input.projectId),
    }),
);
