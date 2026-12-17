import { query } from "@graphed/cloud-sdk";
import { desc, eq } from "drizzle-orm";
import { empty, type ReadContext } from "../inputs.js";
import { accountKey, readSetup } from "../storage.js";
import { reviews } from "../tables.js";

export default query({ input: empty }, async (_, ctx: ReadContext) =>
  ctx.db
    .select()
    .from(reviews)
    .where(
      eq(
        reviews.account,
        accountKey((await readSetup(ctx.db, ctx.settings)).config),
      ),
    )
    .orderBy(desc(reviews.createdAt))
    .limit(50),
);
