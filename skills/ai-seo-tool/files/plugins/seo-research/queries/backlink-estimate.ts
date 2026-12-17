import { query } from "@graphed/cloud-sdk";
import { z } from "zod";
import { backlinksInput, type SeoContext } from "../inputs.js";
import { competitorDomains } from "../market.js";
import { getProject } from "../projects.js";
import { backlinksEstimate, linkGapEstimate } from "../setup-shared.js";

export default query(
  {
    input: backlinksInput.omit({ domain: true }).extend({
      kind: z.enum(["backlinks", "link-gap"]),
    }),
  },
  async (
    { projectId, kind, competitors, maxRows },
    { sql, settings }: Pick<SeoContext, "sql" | "settings">,
  ) => {
    const project = await getProject(sql, settings, projectId);
    const count = competitorDomains(
      project.domain,
      competitors ?? project.competitors,
    ).length;
    return {
      maxRows,
      ...(kind === "link-gap"
        ? linkGapEstimate(count, maxRows)
        : backlinksEstimate(count, maxRows)),
    };
  },
);
