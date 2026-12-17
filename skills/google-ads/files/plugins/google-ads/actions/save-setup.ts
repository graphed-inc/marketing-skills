import { action } from "@graphed/cloud-sdk";
import { and, eq, sql } from "drizzle-orm";
import type { WriteContext } from "../inputs.js";
import { setupUpdate, transition } from "../setup-shared.js";
import { settings } from "../settings-shared.js";
import { accountKey, readSetup, writeSetup } from "../storage.js";
import { listSources } from "../warehouse.js";
import { reviews } from "../tables.js";
export default action({ input: setupUpdate }, (input, ctx: WriteContext) =>
  ctx.db.transaction(async (db) => {
    await db.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext('google-ads:setup'))`,
    );
    const { step } = input;
    const current = await readSetup(db, ctx.settings);
    const next = transition(current.step, step);
    const fields =
      step === "account"
        ? {
            customerId: input.customerId,
            loginCustomerId: input.loginCustomerId,
            productContext: input.productContext,
          }
        : step === "campaigns"
          ? { campaigns: input.campaigns }
          : step === "warehouse"
            ? { warehouseSchema: input.warehouseSchema }
            : {};
    const config = settings.parse({ ...current.config, ...fields });
    if (step === "review") {
      const [completed] = await db
        .select({ id: reviews.id })
        .from(reviews)
        .where(
          and(
            eq(reviews.id, input.reviewId),
            eq(reviews.account, accountKey(config)),
            eq(reviews.status, "completed"),
          ),
        );
      if (!completed)
        throw new Error("Complete the first review before finishing setup.");
    }
    if (step === "warehouse") {
      const [source] = await listSources(
        ctx.tools.warehouse,
        config.warehouseSchema,
      );
      if (!source?.ready)
        throw new Error(
          "Choose a warehouse source with the required Google Ads tables.",
        );
    }
    return writeSetup(db, next, config);
  }),
);
