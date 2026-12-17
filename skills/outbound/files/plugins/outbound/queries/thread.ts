import { query } from "@graphed/cloud-sdk";
import { eq } from "drizzle-orm";
import { draftFailurePrefix } from "../domain-shared.js";
import { failedGeneration, threadMessages } from "../draft-storage.js";
import { id, type ReadContext } from "../inputs.js";
import { drafts, sends } from "../tables.js";

export default query({ input: id }, async ({ id }, { db }: ReadContext) => {
  const messages = await threadMessages(db, id);
  const last = messages.at(-1);
  if (!last) return null;
  const [draft] = await db
    .select()
    .from(drafts)
    .where(eq(drafts.messageId, last.id));
  const [send] = draft
    ? await db.select().from(sends).where(eq(sends.draftId, draft.id))
    : [];
  if (draft?.guard && !send && !draft.guard.startsWith(draftFailurePrefix)) {
    if (await failedGeneration(db, draft))
      return {
        messages,
        draft: { ...draft, guard: draftFailurePrefix + draft.guard },
        send: null,
      };
  }
  return { messages, draft: draft ?? null, send: send ?? null };
});
