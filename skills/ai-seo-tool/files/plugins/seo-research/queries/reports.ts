import { query } from "@graphed/cloud-sdk";
import { z } from "zod";
import { domain, entityId, projectInput, type SeoContext } from "../inputs.js";
import { getProject } from "../projects.js";
import { readReports, reportFilters } from "../reports.js";

export default query(
  {
    input: projectInput.extend({
      ...reportFilters,
      domain: domain.optional(),
      listId: entityId.optional(),
      limit: z.number().int().min(1).max(100).default(1),
    }),
  },
  async (input, ctx: SeoContext) => {
    await getProject(ctx.sql, ctx.settings, input.projectId);
    return readReports(ctx.sql, input);
  },
);
