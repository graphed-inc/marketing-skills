import { query } from "@graphed/cloud-sdk";
import { z } from "zod";
import type { AiSearchContext } from "../inputs.js";
import { readSetup } from "../setup-storage.js";

export default query(
  { input: z.strictObject({}) },
  (_input, ctx: AiSearchContext) => readSetup(ctx.sql, ctx.settings),
);
