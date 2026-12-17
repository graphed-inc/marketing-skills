import { query } from "@graphed/cloud-sdk";
import { projectInput, type AiSearchContext } from "../inputs.js";
import { getProject } from "../projects.js";

export default query({ input: projectInput }, (input, ctx: AiSearchContext) =>
  getProject(ctx.sql, ctx.settings, input.projectId),
);
