import type { LlmModel } from "@graphed/cloud-sdk";
import {
  creditEstimate,
  estimateLlmMicros,
  formatCreditEstimate,
} from "./ai-cost.js";
import { MAX_DRAFT_TOKENS } from "./agent.js";

export const BATCH_LIMIT = 20;
export const ESTIMATED_INPUT_CHARS = 7700;
export function draftEstimate(
  model: LlmModel,
  count: number,
  inputChars?: number,
  structured = true,
) {
  const cost = (chars: number) =>
    estimateLlmMicros({
      model,
      inputChars: chars,
      maxTokens: MAX_DRAFT_TOKENS,
    });
  const chars = inputChars ?? (structured ? ESTIMATED_INPUT_CHARS : 8500);
  const first = cost(chars);
  const estimate = creditEstimate(0, [
    {
      expected: first.expected,
      micros:
        first.micros +
        (structured ? cost(chars + MAX_DRAFT_TOKENS * 4 + 2048).micros : 0),
      count,
    },
  ]);
  return { ...estimate, label: formatCreditEstimate(estimate) };
}

export function scheduleEstimate(model: LlmModel) {
  return {
    label: "No credits for Instantly sync",
    day: draftEstimate(model, BATCH_LIMIT),
    month: draftEstimate(model, BATCH_LIMIT * 30),
  };
}
