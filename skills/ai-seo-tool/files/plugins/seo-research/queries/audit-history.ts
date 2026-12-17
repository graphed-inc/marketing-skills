import { query } from "@graphed/cloud-sdk";
import { projectInput, type SeoContext } from "../inputs.js";
import { getProject } from "../projects.js";
import { readReports, reportFilters } from "../reports.js";

export default query(
  { input: projectInput.extend({ limit: reportFilters.limit }) },
  async (input, ctx: SeoContext) => {
    await getProject(ctx.sql, ctx.settings, input.projectId);
    return readReports(ctx.sql, { ...input, kind: "site-audit" });
  },
);
