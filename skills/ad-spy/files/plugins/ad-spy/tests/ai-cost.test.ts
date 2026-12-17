import { expect, it } from "vitest";
import { estimateLlmMicros, settleLlmCost } from "../ai-cost.js";

it("prices input and capped output in marked-up micros", () => {
  expect(
    estimateLlmMicros({
      model: "openai/gpt-4o-mini",
      inputChars: 4000,
      maxTokens: 500,
    }),
  ).toEqual({ micros: 518, expected: 345 });
});

it("flags a missing provider charge and preserves a reported zero", () => {
  expect(settleLlmCost(null, 518)).toEqual({
    billedMicros: 518,
    estimated: true,
  });
  expect(settleLlmCost(0, 518)).toEqual({
    billedMicros: 0,
    estimated: false,
  });
});
