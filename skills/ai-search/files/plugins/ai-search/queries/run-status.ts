import { query } from "@graphed/cloud-sdk";
import { projectInput, runId, type AiSearchContext } from "../inputs.js";
import { getProject } from "../projects.js";
import { checkStatus } from "../history.js";

export default query(
  { input: projectInput.extend({ runId }) },
  async (input, ctx: AiSearchContext) => {
    await getProject(ctx.sql, ctx.settings, input.projectId);
    return checkStatus(ctx.sql, input.projectId, input.runId);
  },
);
