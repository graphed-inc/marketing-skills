import { query } from "@graphed/cloud-sdk";
import { projectInput, type SeoContext } from "../inputs.js";
import { readLists } from "../lists.js";
import { getProject } from "../projects.js";

export default query(
  { input: projectInput },
  async ({ projectId }, ctx: SeoContext) => {
    await getProject(ctx.sql, ctx.settings, projectId);
    return readLists(ctx.sql, projectId);
  },
);
