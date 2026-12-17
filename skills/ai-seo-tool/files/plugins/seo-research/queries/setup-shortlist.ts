import { query } from "@graphed/cloud-sdk";
import { z } from "zod";
import { defaultProjectId, type SeoContext } from "../inputs.js";
import { getProject } from "../projects.js";
import { readReports } from "../reports.js";
import { strikingDistanceQueries } from "../search-console.js";

export default query(
  { input: z.strictObject({}) },
  async (_input, ctx: SeoContext) => {
    const project = await getProject(ctx.sql, ctx.settings, defaultProjectId);
    const [setup] = await ctx.sql<{
      runId: string | null;
    }>`SELECT run_id AS "runId" FROM setup WHERE id = 'install'`;
    const [reports, gsc] = await Promise.all([
      setup?.runId
        ? readReports(ctx.sql, {
            projectId: project.id,
            domain: project.domain,
            kind: "keyword-gap",
            runId: setup.runId,
            limit: 1,
          })
        : [],
      strikingDistanceQueries(ctx.tools.warehouse, { ...project, limit: 5 }),
    ]);
    return { research: reports[0]?.result ?? null, gsc };
  },
);
