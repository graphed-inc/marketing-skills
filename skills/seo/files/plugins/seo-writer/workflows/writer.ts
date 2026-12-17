import { progress } from "@graphed/cloud-sdk";
import { FatalError } from "workflow";
import { cachedLlmCall, cachedToolCall } from "./paid-tools.js";
import {
  beginWork,
  dailySelection,
  failWork,
  finishDaily,
  type Work,
} from "./storage.js";
import {
  briefToolInput,
  gatherBrief,
  prepareDraft,
  preparePush,
  prepareVoice,
  sendDraft,
  storeBrief,
  storeDraft,
  storeVoice,
} from "./generate-steps.js";
import { reconcileBilling } from "./reconcile-billing.js";

const budgetMessage = "The daily credit limit has been reached";

function paidOutput(result: Awaited<ReturnType<typeof cachedToolCall>>) {
  if (result.status === "budget") throw new FatalError(budgetMessage);
  if (result.status === "error") throw new FatalError(result.error);
  return result.output;
}

async function briefWork(input: Work) {
  const run = await beginWork(input, "brief");
  try {
    await progress({ message: "Reading the search results" });
    const request = await briefToolInput(run);
    const serp = await cachedToolCall({
      ...request,
      projectId: run.project.id,
      key: `${run.key}:serp`,
      ttlDays: 1,
    });
    const gathered = await gatherBrief(run, paidOutput(serp));
    await progress({ message: "Writing the content brief" });
    const result = await cachedLlmCall(
      {
        tool: "llm:writer-brief",
        briefCandidates: gathered.candidates,
        projectId: run.project.id,
        key: run.key,
        ttlDays: 1,
      },
      gathered.request,
    );
    return await storeBrief(run, gathered, paidOutput(result));
  } catch (error) {
    const message =
      error instanceof Error ? error.message.slice(0, 300) : "Brief failed";
    await failWork(run, message, message === budgetMessage);
    throw new FatalError(message);
  }
}

async function draftWork(input: Work) {
  const run = await beginWork(input, "draft");
  try {
    const prepared = await prepareDraft(run);
    await progress({ message: "Writing the article draft" });
    const request = {
      projectId: run.project.id,
      ttlDays: 1,
      revision: `${run.priorBrief?.id ?? ""}:${run.priorDraft?.version ?? 0}`,
    };
    const outputs = [];
    for (const [index, part] of prepared.plan.entries()) {
      await progress({
        message: `Writing article draft · ${index + 1}/${prepared.plan.length}`,
      });
      outputs.push(
        paidOutput(
          await cachedLlmCall(
            {
              ...request,
              key: `${run.key}:part:${index}`,
              tool: `llm:writer-draft-${part.part}`,
            },
            part.request,
          ),
        ),
      );
    }
    return await storeDraft(run, prepared.input, outputs);
  } catch (error) {
    const message =
      error instanceof Error ? error.message.slice(0, 300) : "Draft failed";
    await failWork(run, message, message === budgetMessage);
    throw new FatalError(message);
  }
}

export async function runBrief(input: Work) {
  "use workflow";
  try {
    return await briefWork(input);
  } finally {
    await reconcileBilling();
  }
}

export async function runDraft(input: Work) {
  "use workflow";
  try {
    return await draftWork(input);
  } finally {
    await reconcileBilling();
  }
}

export async function runVoice(input: Work) {
  "use workflow";
  try {
    const run = await beginWork(input, "voice");
    try {
      const prepared = await prepareVoice(run);
      if (!prepared) return await storeVoice(run, null);
      const result = await cachedLlmCall(
        {
          tool: "llm:writer-voice",
          projectId: run.project.id,
          key: run.key,
          ttlDays: 7,
        },
        prepared,
      );
      return await storeVoice(run, paidOutput(result));
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message.slice(0, 300)
          : "Voice draft failed";
      await failWork(run, message, message === budgetMessage);
      throw new FatalError(message);
    }
  } finally {
    await reconcileBilling();
  }
}

export async function runPush(input: Work) {
  "use workflow";
  const run = await beginWork(input, "push");
  try {
    const config = await preparePush(run, input.draftId);
    if (config.status === "existing") return config;
    const result = await sendDraft(run, config);
    if (result.status === "rejected") throw new FatalError(result.error);
    return result;
  } catch (error) {
    const message =
      error instanceof Error ? error.message.slice(0, 300) : "CMS push failed";
    await failWork(run, message);
    throw new FatalError(message);
  }
}

export async function runDaily() {
  "use workflow";
  try {
    const selection = await dailySelection();
    if (!selection) return { drafted: 0, failed: 0, exhausted: false };
    let drafted = 0;
    let failed = 0;
    let exhausted = false;
    for (const { itemId, needsBrief } of selection.items) {
      try {
        const input = { projectId: selection.projectId, itemId };
        if (needsBrief) await briefWork(input);
        await draftWork(input);
        drafted++;
      } catch (error) {
        if (error instanceof Error && error.message === budgetMessage) {
          exhausted = true;
          break;
        }
        failed++;
      }
    }
    await finishDaily(selection.runId, exhausted, failed > 0);
    return { drafted, failed, exhausted };
  } finally {
    await reconcileBilling();
  }
}
