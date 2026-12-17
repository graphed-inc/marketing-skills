import { withStepContext } from "@graphed/cloud-sdk";
import { getWorkflowMetadata, sleep } from "workflow";
import { getRun } from "workflow/api";
import { refreshLeaseMs, type BoardSelection, type SourceTarget } from "../inputs.js";
import { readBoardSnapshot } from "../board-snapshots.js";
import {
  boardRefreshKey,
  claimRefresh,
  releaseRefresh,
  sourceRefreshKey,
} from "../refresh-claims.js";
import { refreshCatalog } from "../source-catalog.js";

type BoardRefresh = {
  selection: BoardSelection;
  asOf?: string;
  savedAt?: string;
};
type SourceRefresh = { target: SourceTarget; asOf?: string };

export async function refreshBoard(input: BoardRefresh) {
  "use workflow";
  const runId = getWorkflowMetadata().workflowRunId;
  const deadline = Date.now() + refreshLeaseMs;
  do {
    const claim = await claimBoardRefresh(input, runId);
    if (!claim) return { refreshed: true };
    if (claim.runId === runId) {
      try {
        return await materializeBoard({ ...input, selection: claim.selection });
      } finally {
        await clearRefresh(claim.key, runId);
      }
    }
    if (claim.runId && !input.savedAt) return waitForRefresh(claim.runId);
    // Recheck the saved revision once the competing refresh releases its claim.
    await sleep("2s");
  } while (Date.now() < deadline);
  throw new Error("The dashboard refresh timed out.");
}

export async function refreshSources(input: SourceRefresh) {
  "use workflow";
  const runId = getWorkflowMetadata().workflowRunId;
  const deadline = Date.now() + refreshLeaseMs;
  do {
    const claim = await claimSourceRefresh(input.target, runId);
    if (!claim.runId) {
      await sleep("2s");
      continue;
    }
    if (claim.runId !== runId) return waitForRefresh(claim.runId);
    try {
      return await materializeSources(input);
    } finally {
      await clearRefresh(claim.key, runId);
    }
  } while (Date.now() < deadline);
  throw new Error("The dashboard refresh timed out.");
}

async function waitForRefresh(runId: string) {
  const deadline = Date.now() + refreshLeaseMs;
  do {
    const status = await refreshStatus(runId);
    if (status === "completed") return { refreshed: true };
    if (status === "failed" || status === "cancelled")
      throw new Error("The dashboard refresh did not complete.");
    await sleep("2s");
  } while (Date.now() < deadline);
  throw new Error("The dashboard refresh timed out.");
}

async function refreshStatus(runId: string) {
  "use step";
  return getRun(runId).status;
}

async function claimBoardRefresh({ selection, savedAt }: BoardRefresh, runId: string) {
  "use step";
  return withStepContext(async (context) => {
    const claim = await boardRefreshKey(context.db, selection, savedAt);
    if (!claim) return;
    return { ...claim, runId: await claimRefresh(context, claim.key, runId) };
  });
}

async function claimSourceRefresh(target: SourceTarget, runId: string) {
  "use step";
  return withStepContext(async (context) => {
    const key = sourceRefreshKey(target);
    return { key, runId: await claimRefresh(context, key, runId) };
  });
}

async function clearRefresh(key: string, runId: string) {
  "use step";
  await withStepContext(({ db }) => releaseRefresh(db, key, runId));
}

export async function materializeBoard({
  selection,
  asOf,
  savedAt,
}: BoardRefresh) {
  "use step";
  await withStepContext(async (context) => {
    await readBoardSnapshot(selection, context, { asOf, newerThan: savedAt });
  });
  return { refreshed: true };
}

export async function materializeSources({ target, asOf }: SourceRefresh) {
  "use step";
  await withStepContext((context) => refreshCatalog(target, context, { asOf }));
  return { refreshed: true };
}
