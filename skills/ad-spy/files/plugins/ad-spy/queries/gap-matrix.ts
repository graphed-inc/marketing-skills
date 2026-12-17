import { query } from "@graphed/cloud-sdk";
import { gapMatrix } from "../gaps.js";
import { empty, identifier, type Context } from "../inputs.js";
import { workspaceSettings } from "../setup-storage.js";

export default query(
  { input: empty.extend({ runId: identifier.optional() }) },
  async ({ runId }, ctx: Context) =>
    gapMatrix(ctx.db, (await workspaceSettings(ctx)).brand.domain, runId),
);
