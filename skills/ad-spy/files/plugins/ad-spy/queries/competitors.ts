import { query } from "@graphed/cloud-sdk";
import { readCompetitorSummary } from "../competitor-summaries.js";
import { empty, type Context } from "../inputs.js";
import { workspaceSettings } from "../setup-storage.js";

export default query({ input: empty }, async (_input, ctx: Context) =>
  readCompetitorSummary(ctx, (await workspaceSettings(ctx)).competitors),
);
