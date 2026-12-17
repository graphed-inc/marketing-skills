import { query } from "@graphed/cloud-sdk";
import { pageInput, projectInput, type AiSearchContext } from "../inputs.js";
import { recentChecks } from "../history.js";
import { getProject } from "../projects.js";

export default query(
  { input: projectInput.extend(pageInput) },
  async (input, ctx: AiSearchContext) => {
    await getProject(ctx.sql, ctx.settings, input.projectId);
    return recentChecks(ctx.sql, input);
  },
);
