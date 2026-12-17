import { TOKENS_PER_KEYWORD_PLAN, TOKENS_PER_KEYWORD_PICK } from "../budget.js";
import {
  progress,
  type LlmRequest,
  withStepContext,
  type StepContext,
} from "@graphed/cloud-sdk";
import { FatalError } from "workflow";
import type { z } from "zod";
import { structuralSchema } from "../model-contract.js";
import type { AiSearchSettings, Project, PromptInput } from "../inputs.js";
import {
  keywordCandidates,
  keywordPicks,
  keywordPlan,
  keywordSelection,
} from "../keywords.js";
import { getProject, insertPrompts, seedProject } from "../projects.js";
import type { keywordPromptsInput } from "../setup.js";
import { record, string } from "../tool-results.js";
import { cachedLlmCall, cachedToolCall } from "./paid-tools.js";
import { claimAttempt, saveAttemptResult } from "./setup-draft.js";
import { reconcileBilling } from "./reconcile-billing.js";

async function keywordProject(projectId: string) {
  "use step";
  return withStepContext(
    async ({ sql, settings }: StepContext<AiSearchSettings>) => {
      await seedProject(sql, settings, projectId);
      return getProject(sql, settings, projectId);
    },
  );
}

async function savePicks(projectId: string, picks: PromptInput[]) {
  "use step";
  return withStepContext(({ sql }) => insertPrompts(sql, projectId, picks));
}

// Catalog rates in micros for a Labs request and its maximum returned rows.
const labsBaseMicros = 13_800;
const labsItemMicros = 138;
const suggestionLimit = 20;

export function keywordPlanRequest(
  project: Pick<
    Project,
    "brand" | "domain" | "about" | "topics" | "language" | "location"
  >,
  seeds: string[],
): LlmRequest {
  return {
    maxTokens: TOKENS_PER_KEYWORD_PLAN,
    schema: structuralSchema(keywordPlan),
    messages: [
      {
        role: "system",
        content:
          "Suggest seeds (4–8 generic category keywords) and combos (up to 40 search phrases such as 'best CRM for roofing companies'). Use the target market language, the business's topics, and buyer industries or roles. Exclude brand names.",
      },
      {
        role: "user",
        content: JSON.stringify({
          brand: project.brand,
          domain: project.domain,
          about: project.about,
          topics: project.topics,
          language: project.language,
          location: project.location,
          seeds,
        }),
      },
    ],
  };
}

export function keywordSelectionRequest(
  project: Pick<Project, "about" | "topics">,
  count: number,
  candidates: { keyword: string; volume: number }[],
): LlmRequest {
  return {
    maxTokens: TOKENS_PER_KEYWORD_PICK,
    schema: structuralSchema(keywordSelection),
    messages: [
      {
        role: "system",
        content:
          "For each pick use its zero-based candidate index and a short topic. Prefer best X for Y phrases and comparison or purchase intent. Skip definitions, jobs, courses, and searches outside the business's offering.",
      },
      {
        role: "user",
        content: JSON.stringify({
          count,
          about: project.about,
          topics: project.topics,
          candidates: candidates.map(({ keyword, volume }) => [
            keyword,
            volume,
          ]),
        }),
      },
    ],
  };
}

export async function keywordPrompts(
  input: z.output<typeof keywordPromptsInput>,
) {
  "use workflow";
  try {
    const result = await collectKeywordPrompts(input);
    if (input.attempt) {
      const { picks, budgetStopped, warning } = result;
      await saveAttemptResult({ picks, budgetStopped, warning });
    }
    return result;
  } finally {
    await reconcileBilling();
  }
}

async function collectKeywordPrompts(
  input: z.output<typeof keywordPromptsInput>,
) {
  const { projectId } = input;
  if (input.attempt) await claimAttempt("keywords", input.attempt);
  const project = await keywordProject(projectId);
  await progress({ message: "Preparing best X for Y keyword seeds" });
  const strategy = await cachedLlmCall(
    {
      projectId,
      tool: "llm:keyword-plan",
      key: "keyword-plan",
      ttlDays: 7,
    },
    keywordPlanRequest(project, input.seeds),
  );
  if (strategy.status === "budget")
    throw new FatalError("The daily credit limit has been reached");
  if (strategy.status !== "ok") throw new FatalError(strategy.error);
  const strategyOutput = record(strategy.output);
  const plan = keywordPlan.parse(strategyOutput.json);
  const warnings = [string(strategyOutput.warning)];
  const seeds = [
    ...new Set([
      ...input.seeds.map((value) => value.toLowerCase()),
      ...plan.seeds,
    ]),
  ].slice(0, 8);
  const suggestions = [
    ...new Set(
      seeds.flatMap((seed) => [
        seed,
        `best ${seed.replace(/^best /, "").replace(/ for$/, "")} for`,
      ]),
    ),
  ];
  const market = {
    locationCode: project.location,
    languageCode: project.language,
  };
  const results = [];
  let budgetStopped = false;
  for (const [index, keyword] of suggestions.entries()) {
    await progress({
      message: `Researching keyword seed ${index + 1} of ${suggestions.length}`,
    });
    const result = await cachedToolCall({
      projectId,
      key: `keyword:${index}`,
      tool: "dataforseo:labs.keyword_suggestions.live",
      input: {
        keyword,
        ...market,
        offset: 0,
        limit: suggestionLimit,
        include_serp_info: false,
        filters: [["keyword_info.search_volume", ">=", input.minVolume]],
        order_by: ["keyword_info.search_volume,desc"],
      },
      micros: labsBaseMicros + labsItemMicros * suggestionLimit,
      ttlDays: 30,
    });
    if (result.status === "budget") {
      budgetStopped = true;
      break;
    }
    if (result.status === "ok") results.push(result.output);
    if (result.status === "error") warnings.push(result.error);
  }
  const combos = [...new Set(plan.combos)].slice(0, 40);
  if (!budgetStopped && combos.length) {
    const result = await cachedToolCall({
      projectId,
      key: "combos",
      tool: "dataforseo:labs.keyword_overview.live",
      input: { keywords: combos, ...market, include_serp_info: false },
      micros: labsBaseMicros + labsItemMicros * combos.length,
      ttlDays: 30,
    });
    if (result.status === "ok") results.push(result.output);
    if (result.status === "error") warnings.push(result.error);
    budgetStopped = result.status === "budget";
  }
  const candidates = keywordCandidates(project, results, input.minVolume);
  let picks: PromptInput[] = [];
  if (candidates.length && !budgetStopped) {
    await progress({
      message: "Selecting buyer prompts from measured search demand",
    });
    const selection = await cachedLlmCall(
      {
        projectId,
        key: "keyword-picks",
        tool: "llm:keyword-picks",
        ttlDays: 7,
      },
      keywordSelectionRequest(project, input.count, candidates),
    );
    budgetStopped = selection.status === "budget";
    if (selection.status === "error") warnings.push(selection.error);
    if (selection.status === "ok") {
      warnings.push(string(record(selection.output).warning));
      try {
        picks = keywordPicks(
          candidates,
          keywordSelection.parse(record(selection.output).json),
          input.count,
        );
      } catch {
        // Measured candidates are available to review even without an AI selection.
      }
    }
  }
  const warning = warnings.filter(Boolean).join(" ");
  return {
    seeds,
    candidates,
    picks,
    budgetStopped,
    ...(warning ? { warning } : {}),
    added: input.add ? await savePicks(projectId, picks) : 0,
  };
}
