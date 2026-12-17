import {
  progress,
  withStepContext,
  type StepContext,
} from "@graphed/cloud-sdk";
import { FatalError, getWorkflowMetadata } from "workflow";
import { analyze, isBranded } from "../analyze.js";
import { engineMicros, runWithinBudget } from "../budget.js";
import {
  availableEngines,
  cloroInput,
  engineConfigs,
  engineLlmInput,
  noAnswer,
  normalize,
  normalizeLlm,
  type NormalizedAnswer,
} from "../engines.js";
import {
  defaultProjectId,
  type AiSearchSettings,
  type Engine,
  type Project,
  type Prompt,
} from "../inputs.js";
import {
  activePrompts,
  getProject,
  listProjects,
  seedProject,
} from "../projects.js";
import { lockOverview, refreshOverview } from "../overview-storage.js";
import { claimSetupRun } from "../setup-storage.js";
import type { AnswerData, CheckSummary } from "../tables.js";
import { record, string } from "../tool-results.js";
import { cachedLlmCall, cachedToolCall } from "./paid-tools.js";
import { reconcileBilling } from "./reconcile-billing.js";

const checkConcurrency = 10;

async function startCheck(
  projectId: string,
  attempt: string | null,
  scheduled: boolean,
) {
  "use step";
  return withStepContext(
    async ({ sql, settings }: StepContext<AiSearchSettings>) => {
      const runId = getWorkflowMetadata().workflowRunId;
      if (attempt) {
        await claimSetupRun(sql, "check", attempt, runId).catch(() => {
          throw new FatalError("Review and confirm this setup Run first");
        });
      }
      const project = await getProject(sql, settings, projectId);
      if (scheduled && project.schedule !== "weekly") return null;
      await seedProject(sql, settings, projectId);
      const list = await activePrompts(sql, projectId);
      const engines = availableEngines(project.engines);
      const total = list.length * engines.length;
      if (attempt && !list.length)
        throw new FatalError(
          "Add an active prompt before starting the first check",
        );
      await sql`
      INSERT INTO "ai-search".checks (project_id, run_id, total) VALUES (${projectId}, ${runId}, ${total}::int)
      ON CONFLICT DO NOTHING
    `;
      return { project, list, engines, total, runId };
    },
  );
}

async function saveAnswer(
  projectId: string,
  prompt: Prompt,
  engine: Engine,
  branded: boolean,
  data: AnswerData,
) {
  "use step";
  await withStepContext(async ({ sql }) => {
    const runId = getWorkflowMetadata().workflowRunId;
    await lockOverview(sql, projectId);
    await sql`
      INSERT INTO "ai-search".answers (project_id, run_id, prompt_id, engine, prompt_text, branded, data)
      VALUES (${projectId}, ${runId}, ${prompt.id}, ${engine}, ${prompt.text},
        ${branded}::boolean, ${JSON.stringify(data)}::jsonb) ON CONFLICT DO NOTHING
    `;
    await refreshOverview(sql, projectId, runId, engine);
  });
}

async function finishCheck(projectId: string, summary: CheckSummary) {
  "use step";
  return withStepContext(async ({ sql }) => {
    const runId = getWorkflowMetadata().workflowRunId;
    await lockOverview(sql, projectId);
    await refreshOverview(sql, projectId, runId);
    await sql`
      UPDATE "ai-search".checks SET summary = ${JSON.stringify(summary)}::jsonb, completed_at = now()
      WHERE project_id = ${projectId} AND run_id = ${runId}
    `;
    return { runId, projectId, ...summary };
  });
}

async function ask(
  project: Project,
  prompt: Prompt,
  engine: Engine,
): Promise<NormalizedAnswer | null> {
  const config = engineConfigs[engine];
  const paid = {
    projectId: project.id,
    key: `answer:${prompt.id}:${engine}`,
    ttlDays: 1,
  };
  if (config.via === "cloro") {
    const result = await cachedToolCall({
      ...paid,
      tool: config.tool,
      micros: engineMicros[engine],
      input: cloroInput(engine, prompt.text, project),
    });
    if (result.status === "budget") return null;
    return result.status === "ok"
      ? normalize(engine, result.output)
      : noAnswer(result.error);
  }
  const result = await cachedLlmCall(
    { ...paid, tool: `llm:${config.model}` },
    engineLlmInput(config, prompt.text, project),
  );
  if (result.status === "budget") return null;
  if (result.status === "error") return noAnswer(result.error);
  const output = record(result.output);
  return normalizeLlm({
    text: string(output.text) ?? "",
    model: string(output.model) ?? config.model,
  });
}

async function collectCheck(
  projectId: string,
  attempt: string | null,
  scheduled = false,
) {
  const check = await startCheck(projectId, attempt, scheduled);
  if (!check) return null;
  const { project, list, engines, total } = check;
  const summary: CheckSummary = {
    attempted: 0,
    answered: 0,
    total,
    named: 0,
    factFlags: 0,
    budgetStopped: false,
  };
  await progress({
    message: `Checking ${list.length} prompts for ${project.brand}`,
    projectId,
    percent: 0,
  });

  const pairs = list.flatMap((prompt) =>
    engines.map((engine) => ({ prompt, engine })),
  );
  const { skipped } = await runWithinBudget(
    pairs,
    async ({ prompt, engine }) => {
      const answer = await ask(project, prompt, engine);
      if (!answer) return false;
      let analysisStopped = false;
      let modelWarning = "";
      const analysis = await analyze(
        project,
        prompt.text,
        answer.text,
        async (input) => {
          const result = await cachedLlmCall(
            {
              projectId,
              key: `read:${prompt.id}:${engine}`,
              tool: "llm:answer-read",
              ttlDays: 7,
            },
            input,
          );
          analysisStopped = result.status === "budget";
          if (result.status === "error") modelWarning = result.error;
          if (result.status !== "ok")
            throw new Error("Answer read unavailable");
          const output = record(result.output);
          modelWarning = string(output.warning) ?? "";
          return {
            text: string(output.text) ?? "",
            model: string(output.model) ?? "",
            json: output.json,
          };
        },
      );
      const warning = modelWarning || analysis.warning;
      await saveAnswer(
        projectId,
        prompt,
        engine,
        isBranded(project, prompt.text),
        { ...answer, ...analysis, ...(warning ? { warning } : {}) },
      );
      if (warning) (summary.warnings ??= []).push(warning);
      summary.attempted++;
      if (answer.ok) summary.answered++;
      if (analysis.mentions.some(({ key }) => key === "me")) summary.named++;
      summary.factFlags += analysis.facts.length;
      return !analysisStopped;
    },
    checkConcurrency,
    () =>
      progress({
        message: `Checked ${summary.attempted} of ${total} answers`,
        projectId,
        percent: Math.round((100 * summary.attempted) / total),
      }),
  );
  summary.budgetStopped = skipped > 0;
  if (summary.budgetStopped)
    await progress({ message: "Stopped at the daily credit limit", projectId });
  return finishCheck(projectId, summary);
}

export async function runCheck(input: { projectId: string }) {
  "use workflow";
  try {
    return await collectCheck(input.projectId, null);
  } finally {
    await reconcileBilling();
  }
}

export async function firstCheck(input: { attempt: string; confirmed: true }) {
  "use workflow";
  try {
    return await collectCheck(defaultProjectId, input.attempt);
  } finally {
    await reconcileBilling();
  }
}

async function scheduledProjects() {
  "use step";
  return withStepContext(
    async ({ sql, settings }: StepContext<AiSearchSettings>) =>
      (await listProjects(sql, settings))
        .filter(({ schedule }) => schedule === "weekly")
        .map(({ id }) => id),
  );
}

export async function weeklyCheck() {
  "use workflow";
  try {
    const projects = [];
    for (const id of await scheduledProjects())
      projects.push(await collectCheck(id, null, true));
    return { projects: projects.filter((item) => item !== null) };
  } finally {
    await reconcileBilling();
  }
}
