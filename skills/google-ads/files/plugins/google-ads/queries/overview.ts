import { query } from "@graphed/cloud-sdk";
import { empty, type ReadContext } from "../inputs.js";
import { getScoreboard } from "../scoreboard.js";
import { readSetup } from "../storage.js";
import { sourceReader } from "../warehouse.js";
export default query({ input: empty }, async (_, ctx: ReadContext) => {
  const { config } = await readSetup(ctx.db, ctx.settings);
  return getScoreboard(
    await sourceReader(ctx.tools.warehouse, config.warehouseSchema),
    config,
  );
});
