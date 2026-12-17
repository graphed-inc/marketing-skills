import { action } from "@graphed/cloud-sdk";
import { and, eq, inArray, sql } from "drizzle-orm";
import { id, type WriteContext } from "../inputs.js";
import { lockOutbound } from "../storage.js";
import { drafts, sends } from "../tables.js";

export default action({ input: id }, async ({ id }, { db }: WriteContext) => {
  await lockOutbound(db);
  const [send] = await db
    .select({ attempt: sends.attemptKey })
    .from(sends)
    .where(eq(sends.draftId, id));
  if (send) throw new Error("This reply already has a delivery attempt.");
  const [saved] = await db
    .update(drafts)
    .set({ status: "discarded", updatedAt: sql`now()` })
    .where(
      and(eq(drafts.id, id), inArray(drafts.status, ["drafted", "approved"])),
    )
    .returning();
  if (!saved) throw new Error("Choose a draft awaiting review or delivery.");
  return saved;
});
