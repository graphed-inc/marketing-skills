import type { LlmModel, LlmRequest } from "@graphed/cloud-sdk";

// OpenRouter GET https://openrouter.ai/api/v1/models, fetched 2026-12-13 UTC.
// Token prices are USD per million tokens, fees are USD per call.
// For web-search models, assume one search at the listed web_search rate.
const prices = {
  "openai/gpt-4o-mini": { input: 0.15, output: 0.6, fee: 0 },
  "openai/gpt-4o": { input: 2.5, output: 10, fee: 0 },
  "google/gemini-2.5-flash-lite": { input: 0.1, output: 0.4, fee: 0 },
  "anthropic/claude-haiku-4.5": { input: 1, output: 5, fee: 0 },
  "anthropic/claude-haiku-4.5:online": { input: 1, output: 5, fee: 0.01 },
  "perplexity/sonar": { input: 1, output: 1, fee: 0.005 },
  "anthropic/claude-sonnet-4.5": { input: 3, output: 15, fee: 0 },
} satisfies Record<LlmModel, { input: number; output: number; fee: number }>;

const toolsMarkup = 1.15;
export const microsPerCredit = 10_000;

export function estimateLlmMicros({
  model = "openai/gpt-4o-mini",
  inputChars,
  maxTokens,
}: {
  model?: LlmModel;
  inputChars: number;
  maxTokens: number;
}) {
  const { input, output, fee } = prices[model];
  const inputMicros = (inputChars / 4) * input + fee * 1_000_000;
  const cost = (tokens: number) =>
    Math.ceil((inputMicros + tokens * output) * toolsMarkup);
  return { micros: cost(maxTokens), expected: cost(maxTokens / 2) };
}

export function estimateRequestMicros({
  messages,
  model,
  maxTokens = 4096,
}: LlmRequest) {
  const inputChars = messages.reduce(
    (total, { content }) =>
      total +
      (typeof content === "string"
        ? content.length
        : content.reduce(
            (chars, part) =>
              chars + (part.type === "text" ? part.text.length : 0),
            0,
          )),
    0,
  );
  return estimateLlmMicros({ model, inputChars, maxTokens }).micros;
}

export function settleLlmCost(
  billedMicros: number | null,
  estimatedMicros: number,
) {
  return {
    billedMicros: billedMicros ?? estimatedMicros,
    estimated: billedMicros === null,
  };
}

export function creditEstimate(
  toolMicros: number,
  calls: { micros: number; expected: number; count: number }[] = [],
  maxToolMicros = toolMicros,
) {
  const expectedAiMicros = calls.reduce(
    (sum, call) => sum + call.count * call.expected,
    0,
  );
  const maxAiMicros = calls.reduce(
    (sum, call) => sum + call.count * call.micros,
    0,
  );
  return {
    credits: (toolMicros + expectedAiMicros) / microsPerCredit,
    toolCredits: toolMicros / microsPerCredit,
    aiCredits: expectedAiMicros / microsPerCredit,
    maxCredits: (maxToolMicros + maxAiMicros) / microsPerCredit,
    llmCalls: calls.reduce((sum, call) => sum + call.count, 0),
    aiEstimated: true as const,
  };
}

const displayCredits = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 2,
});

export function formatBilledCredits(billedMicros: number) {
  return displayCredits.format(billedMicros / microsPerCredit);
}

export function formatCreditEstimate(
  estimate: Pick<
    ReturnType<typeof creditEstimate>,
    "credits" | "toolCredits" | "aiCredits" | "maxCredits"
  > & { competitorSizeUncertain?: boolean },
  showMax = false,
) {
  const {
    credits,
    toolCredits,
    aiCredits,
    maxCredits,
    competitorSizeUncertain,
  } = estimate;
  if (!maxCredits) return "No credits";
  if (competitorSizeUncertain)
    return `${displayCredits.format(credits)} – ${displayCredits.format(maxCredits)} credits (competitor size unknown)`;
  const ai = displayCredits.format(aiCredits);
  const expected =
    aiCredits && !toolCredits
      ? `≈ ${ai} credits for AI (estimated)`
      : `≈ ${displayCredits.format(credits)} credits${aiCredits ? ` (≈ ${ai} for AI, estimated)` : ""}`;
  return showMax || maxCredits - credits >= 0.05
    ? `${expected} · up to ${displayCredits.format(maxCredits)} credits`
    : expected;
}
