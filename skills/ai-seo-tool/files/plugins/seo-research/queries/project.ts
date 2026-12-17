import { query } from "@graphed/cloud-sdk";
import { projectInput, type SeoContext } from "../inputs.js";
import { getProject } from "../projects.js";

export default query({ input: projectInput }, (input, ctx: SeoContext) =>
  getProject(ctx.sql, ctx.settings, input.projectId),
);
