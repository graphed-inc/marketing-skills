import { query } from "@graphed/cloud-sdk";
import { desc, eq } from "drizzle-orm";
import { empty, type ReadContext } from "../inputs.js";
import { accountKey, readSetup } from "../storage.js";
import { mutations } from "../tables.js";

export default query({ input: empty }, async (_, ctx: ReadContext) =>
  ctx.db
    .select()
    .from(mutations)
    .where(
      eq(
        mutations.account,
        accountKey((await readSetup(ctx.db, ctx.settings)).config),
      ),
    )
    .orderBy(desc(mutations.createdAt))
    .limit(50),
);
