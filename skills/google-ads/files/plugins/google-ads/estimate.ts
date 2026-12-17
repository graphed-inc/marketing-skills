import {
  creditEstimate,
  estimateLlmMicros,
  formatCreditEstimate,
} from "./ai-cost.js";
import { judgmentLimit, judgmentTokens } from "./classify.js";

export const keywordResearchMicros = 103_500;
export const keywordTool = "dataforseo:google_ads.keywords_for_site.live";

export function reviewEstimate(ai: boolean) {
  const cost = (inputChars: number) =>
    estimateLlmMicros({ inputChars, maxTokens: judgmentTokens });
  const inputChars = 26_100;
  const first = cost(inputChars);
  const repair = cost(inputChars + judgmentTokens * 4 + 2048);
  const estimate = creditEstimate(
    0,
    ai
      ? [
          {
            expected: first.expected,
            micros: first.micros + repair.micros,
            count: 1,
          },
        ]
      : [],
  );
  return {
    ...estimate,
    label: formatCreditEstimate(estimate),
    maxTerms: judgmentLimit,
  };
}
export function keywordEstimate() {
  const estimate = creditEstimate(keywordResearchMicros);
  return {
    ...estimate,
    label: `≈ ${estimate.credits} credits (≈ 0 for AI, estimated)`,
  };
}
