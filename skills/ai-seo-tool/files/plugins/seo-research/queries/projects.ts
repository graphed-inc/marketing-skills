import { query } from "@graphed/cloud-sdk";
import { z } from "zod";
import type { SeoContext } from "../inputs.js";
import { listProjects } from "../projects.js";

export default query({ input: z.strictObject({}) }, (_input, ctx: SeoContext) =>
  listProjects(ctx.sql, ctx.settings),
);
