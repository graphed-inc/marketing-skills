import { query } from "@graphed/cloud-sdk";
import { z } from "zod";
import { projectInput, type SeoContext } from "../inputs.js";
import { getProject } from "../projects.js";
import { readReports } from "../reports.js";

export default query(
  { input: projectInput.extend({ runId: z.string().trim().min(1).max(200) }) },
  async (input, ctx: SeoContext) => {
    await getProject(ctx.sql, ctx.settings, input.projectId);
    const [result] = await readReports(ctx.sql, { ...input, limit: 1 });
    return result ?? null;
  },
);
