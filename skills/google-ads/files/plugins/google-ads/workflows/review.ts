import {
  withStepContext,
  type StepContext,
  type WarehouseValue,
} from "@graphed/cloud-sdk";
import { and, eq } from "drizzle-orm";
import { FatalError, getWorkflowMetadata } from "workflow";
import { judgmentRequest } from "../classify.js";
import { collectReview, planReview } from "../review.js";
import type { Settings } from "../settings-shared.js";
import { accountKey, readSetup, storeDrafts } from "../storage.js";
import { reviews } from "../tables.js";
import { runPaid } from "./paid.js";
import { reconcileBilling } from "./reconcile-billing.js";

async function begin(attempt?: string) {
  "use step";
  const id = getWorkflowMetadata().workflowRunId;
  return withStepContext(async (ctx: StepContext<Settings>) => {
    const { config, step } = await readSetup(ctx.db, ctx.settings);
    if (!attempt && (!config.dailyReview || step !== "done")) return null;
    const key = attempt ?? "daily:" + new Date().toISOString().slice(0, 10);
    if (!attempt) {
      await ctx.sql`
        UPDATE "google-ads".reviews AS review
        SET attempt = review.attempt || ':' || review.id,
          summary = CASE WHEN review.status = 'running' THEN 'Review ended before it finished.' ELSE review.summary END,
          status = 'failed'
        FROM workflow.workflow_runs AS run
        WHERE review.attempt = ${key}
          AND review.status <> 'completed'
          AND run.id = review.id
          AND run.status::text IN (${"completed"}, ${"failed"}, ${"cancelled"})
      `;
    }
    const account = accountKey(config);
    const [created] = await ctx.db
      .insert(reviews)
      .values({
        id,
        attempt: key,
        account,
        status: "running",
        summary: "Reviewing warehouse data",
      })
      .onConflictDoNothing()
      .returning({ id: reviews.id });
    if (!created) {
      const [existing] = await ctx.db
        .select()
        .from(reviews)
        .where(eq(reviews.attempt, key));
      if (existing?.id !== id) return null;
    }
    return { id, key, config };
  });
}
async function read(config: Settings) {
  "use step";
  return withStepContext(({ tools }) => collectReview(config, tools));
}
async function finish(
  run: { id: string; key: string; config: Settings },
  data: Awaited<ReturnType<typeof read>>,
  judgments: WarehouseValue,
  note: string,
) {
  "use step";
  const { id, key, config } = run;
  const result = planReview(config, data, judgments);
  return withStepContext(({ db }) =>
    db.transaction(async (tx) => {
      const [current] = await tx
        .select()
        .from(reviews)
        .where(eq(reviews.id, id))
        .for("update");
      if (current?.status === "completed")
        return { id, summary: current.summary };
      const count = await storeDrafts(tx, config, key, result.drafts, id);
      const duplicate = result.drafts.length - count;
      const summary = [
        count === result.drafts.length
          ? result.summary
          : `${count} proposals generated. ${duplicate} matching proposals already awaiting a decision.`,
        note,
      ]
        .filter(Boolean)
        .join(" ");
      await tx
        .update(reviews)
        .set({
          start: data.overview.start,
          end: data.overview.end,
          scoreboard: data.overview,
          terms: result.terms.map(({ term, classification }) => ({
            term,
            classification,
          })),
          summary,
          status: "completed",
        })
        .where(eq(reviews.id, id));
      return { id, count, summary };
    }),
  );
}
async function fail(id: string, summary: string) {
  "use step";
  await withStepContext(async ({ db }) => {
    await db
      .update(reviews)
      .set({ status: "failed", summary })
      .where(and(eq(reviews.id, id), eq(reviews.status, "running")));
  });
}
async function review(attempt?: string, ai = false) {
  const run = await begin(attempt);
  if (!run) return { skipped: true };
  try {
    const data = await read(run.config);
    const paid =
      ai && data.candidates.length && run.config.productContext
        ? await runPaid(
            run.id,
            run.key,
            {
              kind: "review",
              input: judgmentRequest(run.config, data.candidates),
            },
            data.candidates,
          )
        : null;
    const judgments = paid?.ok ? paid.output : [];
    const note =
      paid && !paid.ok
        ? paid.message
        : ai && !run.config.productContext
          ? "Add product context in Settings to use AI."
          : (paid?.warning ?? "");
    return await finish(run, data, judgments, note);
  } catch (error) {
    const message =
      error instanceof Error ? error.message.slice(0, 300) : "Review failed.";
    await fail(run.id, message);
    throw new FatalError(message);
  }
}
export async function runReview(input: { attempt: string; ai: boolean }) {
  "use workflow";
  try {
    return await review(input.attempt, input.ai);
  } finally {
    await reconcileBilling();
  }
}
export async function runDailyReview() {
  "use workflow";
  try {
    return await review();
  } finally {
    await reconcileBilling();
  }
}
