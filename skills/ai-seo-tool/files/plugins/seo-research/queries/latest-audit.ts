import { query } from "@graphed/cloud-sdk";
import { projectInput, type SeoContext } from "../inputs.js";
import { getProject } from "../projects.js";
import { readReports } from "../reports.js";

export default query(
  { input: projectInput },
  async (input, ctx: SeoContext) => {
    const { domain } = await getProject(ctx.sql, ctx.settings, input.projectId);
    const [audit] = await readReports(ctx.sql, {
      ...input,
      domain,
      kind: "site-audit",
      limit: 1,
    });
    return audit ?? null;
  },
);
