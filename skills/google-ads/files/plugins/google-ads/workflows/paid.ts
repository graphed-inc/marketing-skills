import {
  preserveToolResult,
  readToolError,
  unwrapToolResult,
} from "../tool-error.js";
import {
  withStepContext,
  type LlmRequest,
  type StepContext,
  type WarehouseValue,
} from "@graphed/cloud-sdk";
import {
  judgmentRepair,
  readJudgments,
  recoverJudgments,
} from "../classify.js";
import {
  checkModelReply,
  replySchemaUnavailable,
  withModelRepair,
} from "../model-contract.js";
import { z } from "zod";
import { and, eq, gte, sql } from "drizzle-orm";
import {
  estimateRequestMicros,
  microsPerCredit,
  settleLlmCost,
} from "../ai-cost.js";
import { keywordResearchMicros, keywordTool } from "../estimate.js";
import type { Settings } from "../settings-shared.js";
import { hash, readSetup } from "../storage.js";
import { toolCalls } from "../tables.js";
import { savePendingRun, settleEndedRuns } from "./held-calls.js";

type Request =
  | { kind: "review"; input: LlmRequest }
  | { kind: "keywords"; target: string };
async function reserve(runId: string, attempt: string, request: Request) {
  "use step";
  const id = `${request.kind}:${attempt}`;
  const fingerprint = hash(JSON.stringify(request));
  const estimatedMicros =
    request.kind === "review"
      ? estimateRequestMicros(request.input)
      : keywordResearchMicros;
  const tool = request.kind === "review" ? "llm:review" : keywordTool;
  return withStepContext(async (ctx: StepContext<Settings>) =>
    ctx.db.transaction(async (db) => {
      await db.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext('google-ads:spend'))`,
      );
      const [existing] = await db
        .select()
        .from(toolCalls)
        .where(eq(toolCalls.id, id));
      if (existing) {
        if (existing.fingerprint !== fingerprint)
          return {
            status: "error" as const,
            message: "This attempt has different inputs.",
          };
        if (existing.status === "completed")
          return { status: "completed" as const, output: existing.output };
        if (request.kind === "review" && existing.status === "failed") {
          const [repaired] = await db
            .select({ output: toolCalls.output })
            .from(toolCalls)
            .where(
              and(
                eq(toolCalls.id, `${id}:repair`),
                eq(toolCalls.status, "completed"),
              ),
            );
          if (repaired)
            return { status: "completed" as const, output: repaired.output };
        }
        if (existing.status !== "reserved" || existing.runId !== runId)
          return {
            status: "error" as const,
            message: "This paid attempt has already been used.",
          };
        return { status: "reserved" as const, id, estimatedMicros };
      }
      const { config } = await readSetup(db, ctx.settings);
      const day = new Date().toISOString().slice(0, 10);
      const [spent] = await db
        .select({
          micros: sql<number>`coalesce(sum(
      CASE WHEN ${toolCalls.status} = 'reserved' THEN ${toolCalls.estimatedMicros}
      ELSE coalesce(${toolCalls.billedMicros}, 0) END), 0)::float8`,
        })
        .from(toolCalls)
        .where(gte(toolCalls.createdAt, day + "T00:00:00Z"));
      if (
        (spent?.micros ?? 0) + estimatedMicros >
        config.dailyCreditLimit * microsPerCredit
      )
        return {
          status: "budget" as const,
          message: "The daily credit limit would be exceeded.",
        };
      await db.insert(toolCalls).values({
        id,
        fingerprint,
        runId,
        tool,
        estimatedMicros,
        status: "reserved",
      });
      return { status: "reserved" as const, id, estimatedMicros };
    }),
  );
}

async function complete(
  id: string,
  output: WarehouseValue,
  toolRunId: string | null,
  billedMicros: number | null,
  estimated: boolean,
  ok: boolean,
) {
  "use step";
  await withStepContext(async ({ db }) => {
    await db
      .update(toolCalls)
      .set({
        output,
        toolRunId,
        billedMicros,
        estimated,
        status: ok ? "completed" : "failed",
      })
      .where(and(eq(toolCalls.id, id), eq(toolCalls.status, "reserved")));
  });
}

function keywordHistoryWindow() {
  const now = new Date();
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  // We use search_volume only. The vendor has no row pagination, so keep
  // the unused monthly_searches array down to two complete months. The
  // provider can reject a range that starts in the latest month if its
  // monthly data has not refreshed yet.
  return {
    date_from: new Date(Date.UTC(year, month - 2, 1))
      .toISOString()
      .slice(0, 10),
    date_to: new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10),
  };
}

async function invokePaidTool(
  request: Request,
  historyWindow: ReturnType<typeof keywordHistoryWindow> | undefined,
  id: string,
) {
  "use step";
  return savePendingRun(id, () =>
    withStepContext(({ tools }) =>
      preserveToolResult(async () =>
        request.kind === "review"
          ? tools.llm(request.input).then(({ json, run, billedMicros }) => ({
              output: json,
              run,
              billedMicros,
            }))
          : tools.call(keywordTool, {
              target: request.target,
              locationCode: 2840,
              languageCode: "en",
              ...historyWindow,
            }),
      ),
    ),
  );
}

type PaidOutcome =
  | { ok: true; output: WarehouseValue; warning?: string }
  | { ok: false; message: string };
type ValidationFailure = { ok: false; issues: string; json: WarehouseValue };

async function runReserved(
  runId: string,
  attempt: string,
  request: Request,
  candidates: string[] = [],
  repair?: {
    original: WarehouseValue;
    partial?: ReturnType<typeof judgmentRepair>;
  },
): Promise<PaidOutcome | ValidationFailure> {
  let state = await reserve(runId, attempt, request);
  if (state.status === "budget") {
    // Calls left by cancelled runs may be all that fills the budget.
    await settleEndedRuns();
    state = await reserve(runId, attempt, request);
  }
  if (state.status === "error" || state.status === "budget")
    return { ok: false as const, message: state.message };

  function validate(output: WarehouseValue): PaidOutcome | ValidationFailure {
    if (request.kind !== "review") return { ok: true, output };
    const reply = checkModelReply(output, (json) => {
      if (repair) return recoverJudgments(json, candidates, repair.partial);
      return { json: readJudgments(json, candidates), warning: "" };
    });
    const fallback =
      repair && !reply.ok && !repair.partial
        ? checkModelReply(repair.original, (json) =>
            recoverJudgments(json, candidates),
          )
        : null;
    const checked = fallback?.ok ? fallback : reply;
    if (!checked.ok) {
      if (repair?.partial?.keep.length) {
        return {
          ok: true,
          output: repair.partial.keep,
          warning: [
            repair.partial.warning,
            `Dropped ${repair.partial.terms.length} classifications (invalid repair).`,
          ]
            .filter(Boolean)
            .join(" "),
        };
      }
      return checked;
    }
    return {
      ok: true,
      output: checked.value.json,
      ...(checked.value.warning ? { warning: checked.value.warning } : {}),
    };
  }
  if (state.status === "completed") {
    if (request.kind !== "review") return { ok: true, output: state.output };
    const saved = z.object({
      judgments: z.array(z.json()),
      warning: z.string(),
    });
    const parsed = saved.safeParse(state.output);
    if (parsed.success)
      return {
        ok: true,
        output: parsed.data.judgments,
        warning: parsed.data.warning,
      };
    return validate(state.output);
  }

  const historyWindow =
    request.kind === "keywords" ? keywordHistoryWindow() : undefined;
  const result = await invokePaidTool(request, historyWindow, state.id)
    .then(unwrapToolResult)
    .then(
      (response) => ({ ok: true as const, ...response }),
      (error) => ({
        ok: false as const,
        ...readToolError(
          error,
          request.kind === "review" ? "classification" : keywordTool,
          "The provider request failed.",
        ),
      }),
    );
  if (!result.ok) {
    const cost = settleLlmCost(result.billedMicros, state.estimatedMicros);
    await complete(
      state.id,
      null,
      result.run,
      cost.billedMicros,
      cost.estimated,
      false,
    );
    return { ok: false, message: result.message };
  }
  const cost = settleLlmCost(result.billedMicros, state.estimatedMicros);
  const outcome =
    result.output === undefined
      ? { ok: false as const, message: replySchemaUnavailable }
      : validate(result.output);
  await complete(
    state.id,
    outcome.ok
      ? outcome.warning
        ? { judgments: outcome.output, warning: outcome.warning }
        : outcome.output
      : null,
    result.run,
    cost.billedMicros,
    cost.estimated,
    outcome.ok,
  );
  return outcome;
}

export async function runPaid(
  runId: string,
  attempt: string,
  request: Request,
  candidates: string[] = [],
): Promise<PaidOutcome> {
  if (request.kind === "keywords") {
    const result = await runReserved(runId, attempt, request);
    if ("issues" in result) return { ok: false, message: result.issues };
    return result;
  }

  const input = {
    ...request.input,
    idempotencyKey:
      request.input.idempotencyKey ?? `google-ads:review:${attempt}`,
  };
  const { outcome: result } = await withModelRepair<{
    outcome: PaidOutcome | ValidationFailure;
    partial?: ReturnType<typeof judgmentRepair>;
  }>(input, async (modelInput, previous) => {
    const outcome = await runReserved(
      runId,
      previous ? `${attempt}:repair` : attempt,
      { kind: "review", input: modelInput },
      candidates,
      previous && "issues" in previous.outcome
        ? { original: previous.outcome.json, partial: previous.partial }
        : undefined,
    );
    if (previous) return { value: { outcome } };
    if (!("issues" in outcome)) return { value: { outcome } };
    const partial = judgmentRepair(outcome.json, candidates);
    return {
      value: { outcome, partial },
      invalid: partial
        ? {
            json: partial.json,
            issues: outcome.issues,
            instruction: partial.instruction,
          }
        : outcome,
    };
  });
  return "issues" in result
    ? {
        ok: false as const,
        message: `Invalid search term classifications: ${result.issues.slice(0, 230)}`,
      }
    : result;
}
