import { query } from "@graphed/cloud-sdk";
import { z } from "zod";
import { empty, identifier, pageFields, type Context } from "../inputs.js";
import { workspaceSettings } from "../setup-storage.js";
import { readUsage } from "../usage-storage.js";

const input = empty.extend({
  days: z.number().int().min(1).max(365).default(30),
  runId: identifier.optional(),
  ...pageFields,
});

export default query({ input }, async (input, ctx: Context) =>
  readUsage(ctx.db, input, (await workspaceSettings(ctx)).dailyCreditLimit),
);
