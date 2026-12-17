import { query } from "@graphed/cloud-sdk";
import { buildPrompt } from "../agent.js";
import { draftCandidate } from "../draft-storage.js";
import { draftEstimate } from "../estimate.js";
import { estimateInput, type ReadContext } from "../inputs.js";
import { vendorId } from "../settings-shared.js";
import { loadSetup } from "../storage.js";

export default query(
  { input: estimateInput.extend({ threadId: vendorId.optional() }) },
  async (input, { db, settings }: ReadContext) => {
    const { config } = await loadSetup(db, settings);
    const model = input.model ?? config.model;
    const candidate = input.threadId
      ? await draftCandidate(db, input.threadId, true)
      : null;
    const prompt = candidate
      ? buildPrompt({
          playbook: candidate.playbook.markdown,
          thread: candidate.thread,
          model,
        })
      : null;
    const inputChars = prompt?.messages.reduce(
      (sum, { content }) =>
        sum + (typeof content === "string" ? content.length : 0),
      0,
    );
    return draftEstimate(
      model,
      candidate?.guard ? 0 : input.count,
      inputChars ?? input.inputChars,
      candidate ? true : input.structured,
    );
  },
);
