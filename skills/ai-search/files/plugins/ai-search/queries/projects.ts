import { query } from "@graphed/cloud-sdk";
import { z } from "zod";
import type { AiSearchContext } from "../inputs.js";
import { listProjects } from "../projects.js";

export default query(
  { input: z.strictObject({}) },
  (_input, ctx: AiSearchContext) => listProjects(ctx.sql, ctx.settings),
);
