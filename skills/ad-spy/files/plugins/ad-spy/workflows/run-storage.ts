import {
  withStepContext,
  type AppDatabase,
  type StepContext,
  type WarehouseValue,
} from "@graphed/cloud-sdk";
import { and, eq } from "drizzle-orm";
import { FatalError, getWorkflowMetadata } from "workflow";
import { readySettings, type Settings } from "../inputs.js";
import { setupSettings, type AttemptStep } from "../setup.js";
import {
  claimSetupRun,
  readSetup,
  workspaceSettings,
} from "../setup-storage.js";
import { runs, type RunKind } from "../tables.js";
import { reconcileBilling } from "./reconcile-billing.js";

const attempts: Partial<Record<RunKind, AttemptStep>> = {
  "draft-brand": "brand",
  "resolve-competitors": "competitors",
  pull: "pull",
  research: "research",
};

export async function beginRun(
  kind: RunKind,
  attempt?: string,
  setupExa?: boolean,
) {
  "use step";
  const id = getWorkflowMetadata().workflowRunId;
  return withStepContext(async (ctx: StepContext<Settings>) => {
    const config = await workspaceSettings(ctx);
    if (kind === "daily-pull") {
      if (!config.dailyPull) return null;
      const { step, revision } = await readSetup(ctx);
      if (revision > 0 && step !== "done") return null;
    }
    const step = attempts[kind];
    let values = null;
    if (attempt && step) {
      try {
        values = await claimSetupRun(ctx.db, step, attempt, id);
      } catch (error) {
        throw new FatalError(
          error instanceof Error ? error.message : "Invalid setup attempt",
        );
      }
    }
    const effective = values ? setupSettings(values) : config;
    if (kind === "pull" || kind === "daily-pull" || kind === "research") {
      const validation =
        values && kind === "research" && setupExa !== values.exa;
      if (validation)
        throw new FatalError(
          "Review the current research estimate before starting",
        );
      try {
        readySettings(effective);
      } catch {
        if (kind === "daily-pull") return null;
        throw new FatalError("Add a brand and at least two competitors first");
      }
    }
    const scheduledDay =
      kind === "daily-pull" ? new Date().toISOString().slice(0, 10) : null;
    const inserted = await ctx.db
      .insert(runs)
      .values({
        id,
        kind,
        status: "running",
        attempt: attempt ?? null,
        scheduledDay,
      })
      .onConflictDoNothing()
      .returning({ id: runs.id });
    if (!inserted.length) {
      const [existing] = await ctx.db
        .select({ id: runs.id })
        .from(runs)
        .where(eq(runs.id, id));
      if (!existing) {
        if (kind === "daily-pull") return null;
        throw new FatalError("This setup attempt has already been used");
      }
    }
    return { id, config: effective, setupValues: values };
  });
}

export async function writeRunResult(
  db: AppDatabase,
  id: string,
  result: WarehouseValue,
  error: string | null = null,
) {
  await db
    .update(runs)
    .set({
      status: error === null ? "completed" : "failed",
      result,
      error,
      finishedAt: new Date().toISOString(),
    })
    .where(and(eq(runs.id, id), eq(runs.status, "running")));
}

export async function finishRun(
  result: WarehouseValue,
  error: string | null = null,
) {
  "use step";
  const id = getWorkflowMetadata().workflowRunId;
  await withStepContext(({ db }) => writeRunResult(db, id, result, error));
}

export async function completeRun(
  result: WarehouseValue,
  error: string | null = null,
) {
  await reconcileBilling();
  await finishRun(result, error);
}

export async function failRun(error: Error): Promise<never> {
  const message = error.message.slice(0, 300);
  await completeRun(null, message);
  throw new FatalError(message);
}
