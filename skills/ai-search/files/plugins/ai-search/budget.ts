import {
  creditEstimate,
  estimateLlmMicros,
  microsPerCredit,
} from "./ai-cost.js";
import { availableEngines, engineConfigs } from "./engines-shared.js";
import type { Engine } from "./inputs.js";

export { microsPerCredit } from "./ai-cost.js";

export const TOKENS_PER_ANSWER_READ = 512;
// Answer-reading instructions plus a typical answer, question, and tracked brand facts.
export const ANSWER_READ_INPUT_CHARS = 5000;
// Conservative per-call rates for check maximums and workflow reservations.
export const engineMicros: Record<Engine, number> = {
  chatgpt: 2300,
  aio: 2300,
  aimode: 1840,
  gemini: 1840,
  copilot: 1840,
  "meta-ai": 1840,
  perplexity: 0,
  claude: 0,
};
// In earlier checks, only Google AI Overview showed
// material Cloro charges, at about 0.23 credits per call.
const typicalGoogleOverviewMicros = 2300;
export const homepageMicros = 1000;
export const keywordMicros = 300_000;
export const maxLlmCallsPerRun = 3000;
export const starterPromptCount = 15;

export function promptDraftCalls(count: number) {
  return Math.ceil(count / 6);
}

export const TOKENS_PER_BRAND_DRAFT = 512;
export const TOKENS_PER_PROMPT_BATCH = 512;
export const TOKENS_PER_KEYWORD_PLAN = 512;
export const TOKENS_PER_KEYWORD_PICK = 2048;

// Template, JSON framing, and typical homepage, brand, and keyword evidence.
const BRAND_DRAFT_INPUT_CHARS = 4900;
const PROMPT_BATCH_INPUT_CHARS = 2200;
const KEYWORD_PLAN_INPUT_CHARS = 2300;
const KEYWORD_PICK_INPUT_CHARS = 6800;
const ENGINE_ANSWER_INPUT_CHARS = 160; // Market instructions and buyer question.

const answerReadCost = estimateLlmMicros({
  inputChars: ANSWER_READ_INPUT_CHARS,
  maxTokens: TOKENS_PER_ANSWER_READ,
});

export const setupEstimates = {
  brandDraft: creditEstimate(
    0,
    [
      {
        ...estimateLlmMicros({
          inputChars: BRAND_DRAFT_INPUT_CHARS,
          maxTokens: TOKENS_PER_BRAND_DRAFT,
        }),
        count: 1,
      },
    ],
    homepageMicros,
  ),
  writePrompts: creditEstimate(0, [
    {
      ...estimateLlmMicros({
        inputChars: PROMPT_BATCH_INPUT_CHARS,
        maxTokens: TOKENS_PER_PROMPT_BATCH,
      }),
      count: promptDraftCalls(starterPromptCount),
    },
    {
      ...estimateLlmMicros({
        inputChars: PROMPT_BATCH_INPUT_CHARS,
        maxTokens: TOKENS_PER_PROMPT_BATCH,
      }),
      expected: 0,
      count: 1,
    },
  ]),
  keywordPrompts: creditEstimate(keywordMicros, [
    {
      ...estimateLlmMicros({
        inputChars: KEYWORD_PLAN_INPUT_CHARS,
        maxTokens: TOKENS_PER_KEYWORD_PLAN,
      }),
      count: 1,
    },
    {
      ...estimateLlmMicros({
        inputChars: KEYWORD_PICK_INPUT_CHARS,
        maxTokens: TOKENS_PER_KEYWORD_PICK,
      }),
      count: 1,
    },
  ]),
};

export function fitsDailyBudget(
  limit: number,
  spentMicros: number,
  nextMicros: number,
) {
  return spentMicros + nextMicros <= limit * microsPerCredit;
}

const credits = (micros: number) => micros / microsPerCredit;

export function estimate(
  prompts: number,
  engines: readonly Engine[],
  dailyCreditLimit: number,
  spentToday: number,
) {
  const available = availableEngines(engines);
  const typicalToolMicros = available.reduce(
    (sum, engine) => sum + (engine === "aio" ? typicalGoogleOverviewMicros : 0),
    0,
  );
  const maxToolMicros = available.reduce(
    (sum, engine) => sum + engineMicros[engine],
    0,
  );
  const answerCalls = available.flatMap((engine) => {
    const config = engineConfigs[engine];
    return config.via === "llm"
      ? [
          {
            ...estimateLlmMicros({
              model: config.model,
              inputChars: ENGINE_ANSWER_INPUT_CHARS,
              maxTokens: config.maxTokens,
            }),
            count: 1,
          },
        ]
      : [];
  });
  const calls = [
    ...answerCalls,
    { ...answerReadCost, count: available.length },
  ];
  let remainingCalls = maxLlmCallsPerRun;
  const total = creditEstimate(
    typicalToolMicros * prompts,
    calls.map((call) => {
      const count = Math.min(call.count * prompts, remainingCalls);
      remainingCalls -= count;
      return { ...call, count };
    }),
    maxToolMicros * prompts,
  );
  const perPrompt = creditEstimate(typicalToolMicros, calls, maxToolMicros);
  const remainingMicros = Math.max(
    0,
    Math.round((dailyCreditLimit - spentToday) * microsPerCredit),
  );
  return {
    prompts,
    engines: available,
    ...total,
    perPrompt: perPrompt.credits,
    dailyCreditLimit,
    spentToday,
    remainingToday: credits(remainingMicros),
    promptsThatFit: perPrompt.credits
      ? Math.min(
          prompts,
          Math.floor(
            remainingMicros / Math.round(perPrompt.credits * microsPerCredit),
          ),
        )
      : 0,
  };
}

export async function runWithinBudget<T>(
  items: readonly T[],
  process: (item: T, index: number) => Promise<boolean>,
  concurrency: number,
  afterChunk?: () => Promise<void>,
) {
  if (!Number.isSafeInteger(concurrency) || concurrency < 1)
    throw new RangeError("Concurrency must be a positive integer");
  let processed = 0;
  for (let start = 0; start < items.length; start += concurrency) {
    const chunk = items.slice(start, start + concurrency);
    const results = await Promise.all(
      chunk.map((item, offset) => process(item, start + offset)),
    );
    const completed = results.filter((ok) => ok).length;
    processed += completed;
    await afterChunk?.();
    if (completed < chunk.length) break;
  }
  return { processed, skipped: items.length - processed };
}
