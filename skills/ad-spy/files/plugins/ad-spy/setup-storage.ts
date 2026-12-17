import type { AppDatabase, AppSql } from "@graphed/cloud-sdk";
import { and, eq } from "drizzle-orm";
import type { z } from "zod";
import { lockCompetitorSummaries, refreshCompetitorSummary } from "./competitor-summaries.js";
import { readySettings, settings, type Settings } from "./inputs.js";
import {
  initialSetup,
  setupSettings,
  setupState,
  setupTransition,
  type AttemptStep,
  type setupUpdate,
} from "./setup.js";
import { runs, setup } from "./tables.js";
import { integer, record } from "./tool-results.js";

const setupId = "install";
type DbContext = { db: AppDatabase; settings: Settings };
type SqlContext = {
  sql: (...args: Parameters<AppSql>) => ReturnType<AppSql>;
};

export async function workspaceSettings(ctx: DbContext) {
  const [row] = await ctx.db
    .select({ config: setup.config })
    .from(setup)
    .where(eq(setup.id, setupId));
  return row?.config ? settings.parse(row.config) : ctx.settings;
}

async function installSetup(ctx: DbContext) {
  const [saved] = await ctx.db.select().from(setup).where(eq(setup.id, setupId));
  return saved;
}

// Platform cancellation stops the workflow before its plugin steps can update the saved Run.
async function endedWorkflow({ sql }: SqlContext, runId: string) {
  const [workflow] = await sql`
    SELECT status FROM workflow.workflow_runs WHERE id = ${runId}
  `;
  if (workflow?.status === "cancelled")
    return { status: "cancelled" as const, error: "Run cancelled" };
  if (workflow?.status === "failed")
    return { status: "failed" as const, error: "Workflow failed" };
}

export async function readSetupConfig(
  ctx: DbContext & SqlContext,
  includeAttempt = false,
) {
  const saved = await installSetup(ctx);
  const [attemptRun] = includeAttempt && saved?.runId
    ? await ctx.db.select().from(runs).where(eq(runs.id, saved.runId))
    : [];
  const ended =
    attemptRun?.status === "running"
      ? await endedWorkflow(ctx, attemptRun.id)
      : undefined;
  return {
    ...(saved ? setupState.parse(saved.state) : initialSetup(ctx.settings)),
    revision: saved?.revision ?? 0,
    config: saved?.config ? settings.parse(saved.config) : ctx.settings,
    attemptRun: attemptRun ? { ...attemptRun, ...ended } : null,
  };
}

export async function readSetup(ctx: DbContext) {
  const saved = await installSetup(ctx);
  const state = saved ? setupState.parse(saved.state) : initialSetup(ctx.settings);
  const [attemptRun] = saved?.runId
    ? await ctx.db.select().from(runs).where(eq(runs.id, saved.runId))
    : [];
  return { ...state, revision: saved?.revision ?? 0, attemptRun: attemptRun ?? null };
}

export async function saveSetup(
  ctx: DbContext & SqlContext,
  input: z.output<typeof setupUpdate>,
) {
  const { db } = ctx;
  const [saved] = await db
    .select()
    .from(setup)
    .where(eq(setup.id, setupId))
    .for("update");
  const revision = saved?.revision ?? 0;
  if (input.revision !== revision)
    throw new Error("Setup changed in another tab. Reload to resume.");
  const stored = saved
    ? setupState.parse(saved.state)
    : initialSetup(ctx.settings);
  const { revision: requestedRevision, ...requested } = input;
  const [run] = saved?.runId
    ? await db.select().from(runs).where(eq(runs.id, saved.runId))
    : [];
  // A finished Run has consumed its attempt, so the next one may start.
  const current =
    run && run.status !== "running"
      ? { ...stored, pending: undefined }
      : stored;
  const next = setupTransition(current, requested);
  if (run?.status === "running") {
    const ended = await endedWorkflow(ctx, run.id);
    if (ended) {
      await db
        .update(runs)
        .set({ ...ended, finishedAt: new Date().toISOString() })
        .where(and(eq(runs.id, run.id), eq(runs.status, "running")));
    } else if (Date.now() - Date.parse(run.startedAt) < 2 * 60 * 60 * 1000) {
      throw new Error("Wait for the current setup Run to finish");
    }
  }
  if (next.pending) {
    const [used] = await db
      .select({ id: runs.id })
      .from(runs)
      .where(eq(runs.attempt, next.pending));
    if (used) throw new Error("Use a new setup attempt key");
  }
  const pullConfigChanged =
    current.step === "pull" &&
    JSON.stringify(setupSettings(current.values)) !==
      JSON.stringify(setupSettings(next.values));
  if (pullConfigChanged) next.values.pullRunId = null;
  if (run?.status === "completed") {
    if (
      current.step === "pull" &&
      !pullConfigChanged &&
      (integer(record(run.result ?? null).observedListings) ?? 0) > 0
    )
      next.values.pullRunId = run.id;
    if (
      current.step === "research" &&
      integer(record(run.result ?? null).voices) !== null
    )
      next.values.researchRunId = run.id;
  }
  if (
    current.step === "pull" &&
    next.step === "research" &&
    !next.values.pullRunId
  )
    throw new Error(
      "Confirm and run a first pull with a successful listing before continuing",
    );
  const configChanged =
    (current.step === "platforms" && next.step === "pull") || pullConfigChanged;
  const config = configChanged ? setupSettings(next.values) : (saved?.config ?? null);
  if (configChanged) await lockCompetitorSummaries(db);
  const patch = {
    revision: requestedRevision + 1,
    state: next,
    runId: null,
    config,
  };
  const updated = saved
    ? await db
        .update(setup)
        .set(patch)
        .where(
          and(eq(setup.id, setupId), eq(setup.revision, requestedRevision)),
        )
        .returning()
    : await db
        .insert(setup)
        .values({ id: setupId, ...patch })
        .onConflictDoNothing()
        .returning();
  if (!updated.length)
    throw new Error("Setup changed in another tab. Reload to resume.");
  if (configChanged && config) await refreshCompetitorSummary(ctx, config.competitors);
  return { ...next, revision: patch.revision, attemptRun: null };
}

export async function claimSetupRun(
  db: AppDatabase,
  step: AttemptStep,
  attempt: string,
  runId: string,
) {
  const [row] = await db
    .select()
    .from(setup)
    .where(eq(setup.id, setupId))
    .for("update");
  if (!row || (row.runId && row.runId !== runId))
    throw new Error("Review and confirm this setup Run first");
  const state = setupState.parse(row.state);
  if (state.step !== step || state.pending !== attempt)
    throw new Error("Review and confirm this setup Run first");
  await db.update(setup).set({ runId }).where(eq(setup.id, setupId));
  return state.values;
}

export async function updateSettings(ctx: DbContext & { sql: AppSql }, config: Settings) {
  readySettings(config);
  const { db } = ctx;
  const [row] = await db
    .select()
    .from(setup)
    .where(eq(setup.id, setupId))
    .for("update");
  if (row && row.state.step !== "done")
    throw new Error("Complete setup before changing workspace settings");
  const state = row
    ? { ...row.state, values: { ...row.state.values, ...config } }
    : { ...initialSetup(config), step: "done" as const };
  const revision = (row?.revision ?? 0) + 1;
  await lockCompetitorSummaries(db);
  const updated = await db
    .insert(setup)
    .values({ id: setupId, revision, state, config })
    .onConflictDoUpdate({
      target: setup.id,
      set: { revision, state, config },
      setWhere: eq(setup.revision, revision - 1),
    })
    .returning({ id: setup.id });
  if (!updated.length)
    throw new Error("Setup changed in another tab. Reload to resume.");
  await refreshCompetitorSummary(ctx, config.competitors);
  return config;
}
