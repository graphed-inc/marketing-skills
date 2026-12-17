import {
  creditEstimate,
  estimateLlmMicros,
  microsPerCredit,
  llmInputChars,
} from "./ai-cost.js";
import type { LlmModel, TextLlm } from "@graphed/cloud-sdk";
import {
  modelBriefSchema,
  TOKENS_PER_BRIEF,
  voiceResponseSchema,
} from "./brief-shared.js";
import {
  endingTokenLimit,
  maxDraftCalls,
  introTokenLimit,
  sectionRepairInputChars,
  sectionTokenLimit,
} from "./draft-shared.js";
import {
  semanticRepairIssueLimit,
  semanticRepairPrefix,
  structuralSchema,
} from "./model-contract.js";

export { microsPerCredit } from "./ai-cost.js";
export const costs = {
  serp: 2000,
};

export function fitsDailyBudget(
  limit: number,
  spentMicros: number,
  nextMicros: number,
) {
  return spentMicros + nextMicros <= limit * microsPerCredit;
}

export const TOKENS_PER_VOICE = 512;

// gpt-4o-mini wrote 41 of a 190-word target and stayed short after repair;
// section bodies need a model that follows length.
export const sectionModel: LlmModel = "anthropic/claude-haiku-4.5";

// Representative prompt and evidence sizes, including the provider's schema.
const BRIEF_INPUT_CHARS =
  3943 + JSON.stringify(structuralSchema(modelBriefSchema)).length;
const SECTION_INPUT_CHARS = 4600;
const INTRO_INPUT_CHARS = 4319;
const ENDING_INPUT_CHARS = 4392;
const VOICE_INPUT_CHARS =
  4575 + JSON.stringify(structuralSchema(voiceResponseSchema)).length;
const semanticRepairChars =
  semanticRepairPrefix.length + semanticRepairIssueLimit;

function callCost(
  inputChars: number,
  maxTokens: number,
  model?: LlmModel,
  repairChars = 0,
  expectedOutputTokens?: number,
) {
  const first = estimateLlmMicros({
    inputChars,
    maxTokens,
    model,
    expectedOutputTokens,
  });
  if (!repairChars) return first;
  const repair = estimateLlmMicros({
    model,
    inputChars: inputChars + repairChars,
    maxTokens,
  });
  return { expected: first.expected, micros: first.micros + repair.micros };
}

export const voiceEstimate = creditEstimate(0, [
  { ...callCost(VOICE_INPUT_CHARS, TOKENS_PER_VOICE), count: 1 },
]);
export const briefEstimate = creditEstimate(costs.serp, [
  {
    ...callCost(
      BRIEF_INPUT_CHARS,
      TOKENS_PER_BRIEF,
      undefined,
      semanticRepairChars,
    ),
    count: 1,
  },
]);
const defaultSectionHeadings = [
  "Choose the best size for you",
  "What to check before use",
];
const defaultDraftCosts = [
  {
    ...callCost(INTRO_INPUT_CHARS, introTokenLimit),
    count: 1,
  },
  {
    // Until a brief exists, use a representative section for the estimate.
    ...callCost(
      SECTION_INPUT_CHARS,
      sectionTokenLimit([125, 125], defaultSectionHeadings),
      sectionModel,
      sectionRepairInputChars(defaultSectionHeadings),
    ),
    count: maxDraftCalls - 2,
  },
  {
    // With no brief, allow for the largest FAQ the brief schema accepts.
    ...callCost(
      ENDING_INPUT_CHARS + 30 * 240 + 18 * 240,
      endingTokenLimit(30),
      undefined,
      semanticRepairChars,
    ),
    count: 1,
  },
];
export const maxLlmCallsPerRun = 1100;

type DraftEstimate = {
  request: Parameters<TextLlm>[0];
  expectedOutputTokens: number;
};

export function estimate(
  dailyCreditLimit: number,
  spentMicros: number,
  draftRequests?: (DraftEstimate | Parameters<TextLlm>[0])[],
) {
  const draftCosts =
    draftRequests?.map((entry) => {
      const request = "request" in entry ? entry.request : entry;
      const { messages, maxTokens = 4096, model, schema } = request;
      const fields = schema?.required;
      const headings =
        messages[0]?.content
          .split("\n")
          .filter((line) => /^#{2,3} /.test(line)) ?? [];
      const repairChars =
        Array.isArray(fields) && fields.includes("faq")
          ? semanticRepairChars
          : model === sectionModel
            ? sectionRepairInputChars(headings)
            : 0;
      return {
        ...callCost(
          llmInputChars(request),
          maxTokens,
          model,
          repairChars,
          "request" in entry ? entry.expectedOutputTokens : undefined,
        ),
        count: 1,
      };
    }) ?? defaultDraftCosts;
  const spentToday = spentMicros / microsPerCredit;
  return {
    brief: briefEstimate,
    draft: creditEstimate(0, draftCosts),
    push: creditEstimate(0),
    voice: voiceEstimate,
    dailyCreditLimit,
    spentToday,
    remainingToday: Math.max(0, dailyCreditLimit - spentToday),
  };
}
