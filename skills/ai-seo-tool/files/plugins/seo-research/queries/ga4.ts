import { query } from "@graphed/cloud-sdk";
import { searchConsoleInput, type SeoContext } from "../inputs.js";
import { getProject } from "../projects.js";
import { readGa4 } from "../ga4.js";

export default query(
  { input: searchConsoleInput },
  async (input, ctx: SeoContext) => {
    const project = await getProject(ctx.sql, ctx.settings, input.projectId);
    return readGa4(
      ctx.tools.warehouse,
      project.domain,
      input.days,
      project.ga4Property,
      project.brandTerms,
    );
  },
);
