import { query } from "@graphed/cloud-sdk";
import { cellDetail } from "../gaps.js";
import { cellInput, type Context } from "../inputs.js";
import { workspaceSettings } from "../setup-storage.js";

export default query({ input: cellInput }, async (input, ctx: Context) =>
  cellDetail(ctx.db, (await workspaceSettings(ctx)).brand.domain, input),
);
