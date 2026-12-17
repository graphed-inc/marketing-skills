import { action } from "@graphed/cloud-sdk";
import { and, eq, sql } from "drizzle-orm";
import { validReply } from "../agent.js";
import { editDraftInput, type WriteContext } from "../inputs.js";
import { lockOutbound } from "../storage.js";
import { drafts } from "../tables.js";

export default action(
  { input: editDraftInput },
  async ({ id, subject, body }, { db }: WriteContext) => {
    await lockOutbound(db);
    const [draft] = await db.select().from(drafts).where(eq(drafts.id, id));
    if (!draft || draft.status !== "drafted")
      throw new Error("Choose a draft awaiting review.");
    const reply = {
      subject: subject ?? draft.subject,
      body: body ?? draft.body,
    };
    if (!validReply(reply.subject, reply.body))
      throw new Error("Enter a valid plain-text reply.");
    const [saved] = await db
      .update(drafts)
      .set({ ...reply, status: "approved", updatedAt: sql`now()` })
      .where(and(eq(drafts.id, id), eq(drafts.status, "drafted")))
      .returning();
    return saved ?? draft;
  },
);
