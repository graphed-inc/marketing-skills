import { action } from "@graphed/cloud-sdk";
import { sql } from "drizzle-orm";
import type { WriteContext } from "../inputs.js";
import { platformExplanation, settings } from "../settings-shared.js";
import { readSetup, writeSetup } from "../storage.js";
import { listSources } from "../warehouse.js";

export default action({ input: settings }, (input, ctx: WriteContext) =>
  ctx.db.transaction(async (db) => {
    await db.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext('google-ads:setup'))`,
    );
    const current = await readSetup(db, ctx.settings);
    const config = settings.parse({ ...current.config, ...input });
    if (input.writes?.enabled) throw new Error(platformExplanation);
    if (
      config.warehouseSchema &&
      config.warehouseSchema !== current.config.warehouseSchema &&
      !(await listSources(ctx.tools.warehouse, config.warehouseSchema)).some(
        ({ ready }) => ready,
      )
    )
      throw new Error(
        "Choose a warehouse source with the required Google Ads tables.",
      );
    return writeSetup(db, current.step, config);
  }),
);
