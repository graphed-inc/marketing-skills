import { BATCH_LIMIT } from "../estimate.js";
import { scheduleReply } from "../sending.js";
import { chooseThreads, draftOne } from "./draft.js";
import { dispatchReply } from "./send.js";
import { runSync } from "./sync.js";
import { reconcileBilling } from "./reconcile-billing.js";

export async function scheduledWorkflow() {
  "use workflow";
  try {
    const synced = await runSync(true);
    if (!synced.enabled) return synced;
    const threads = await chooseThreads(BATCH_LIMIT, undefined, true);
    for (const { threadId } of threads) {
      const { mode, draftId } = await draftOne({ threadId, scheduled: true });
      if (draftId)
        await scheduleReply({
          mode,
          draftId,
          send: (id) => dispatchReply(id, "auto"),
        });
    }
    return { ...synced, considered: threads.length };
  } finally {
    await reconcileBilling();
  }
}
