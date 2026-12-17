import { query } from "@graphed/cloud-sdk";
import type { SeoContext } from "../inputs.js";
import { listInput, readList } from "../lists.js";
import { getProject } from "../projects.js";

export default query({ input: listInput }, async (input, ctx: SeoContext) => {
  await getProject(ctx.sql, ctx.settings, input.projectId);
  return readList(ctx.sql, input);
});
