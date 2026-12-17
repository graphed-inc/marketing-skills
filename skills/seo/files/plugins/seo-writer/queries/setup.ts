import { query } from "@graphed/cloud-sdk";
import { z } from "zod";
import type { WriterContext } from "../inputs.js";
import { readSetup } from "../setup-storage.js";

export default query({ input: z.strictObject({}) }, (_, ctx: WriterContext) =>
  readSetup(ctx.sql, ctx.settings),
);
