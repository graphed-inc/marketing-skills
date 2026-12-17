import { query } from "@graphed/cloud-sdk";
import { empty, type ReadContext } from "../inputs.js";
import { listProposals, readSetup } from "../storage.js";
export default query({ input: empty }, async (_, ctx: ReadContext) =>
  listProposals(ctx.db, (await readSetup(ctx.db, ctx.settings)).config),
);
