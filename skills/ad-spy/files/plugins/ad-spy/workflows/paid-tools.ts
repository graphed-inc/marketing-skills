import { deliveryFailure, toolRunFromError } from "../tool-error.js";
import {
  withStepContext,
  type AppTools,
  type WarehouseRow,
  type WarehouseValue,
} from "@graphed/cloud-sdk";
import { and, eq, gt, sql as expression } from "drizzle-orm";
import { z } from "zod";
import { getWorkflowMetadata } from "workflow";
import { estimateRequestMicros, settleLlmCost } from "../ai-cost.js";
import {
  exaMicros,
  fitsDailyBudget,
  homepageMicros,
  maxLlmCallsPerRun,
  scrapeCreatorsMicros,
  TOKENS_PER_AD_BATCH,
  TOKENS_PER_CALL,
  TOKENS_PER_CONCEPT_CALL,
  TOKENS_PER_TAG_BATCH,
  TOKENS_PER_VOICE_BATCH,
} from "../budget.js";
import {
  DailyLimitError,
  type ReadTool,
  type ToolId,
  toolIds,
} from "../sources.js";
import { readMappingReplyMetadata } from "../mapping-diagnostics.js";
import { toolCache, toolCalls } from "../tables.js";
import { cacheKey, record } from "../tool-results.js";
import {
  replySchema,
  replySchemaUnavailable,
  ReplySchemaUnavailableError,
  validateReply,
  type Ask,
} from "../model-contract.js";
import { spentToday } from "../usage-storage.js";
import { savePendingRun, settleEndedRuns } from "./held-calls.js";

type Request = {
  key: string;
  tool: string;
  input: WarehouseRow;
  micros: number;
  limit: number;
  ttlMinutes: number;
};
type Result =
  | { status: "ok"; output: WarehouseValue }
  | {
      status: "error";
      error: string;
      missingSchemaReply?: true;
      oversized?: { run: string; billedMicros: number | null };
    };
type Reservation = { id: string; hash: string };

async function prepare(
  request: Request,
): Promise<
  | Result
  | { status: "budget" }
  | { status: "reserved"; reservation: Reservation }
> {
  "use step";
  const { createHash } = await import("node:crypto");
  const hash = createHash("sha256")
    .update(cacheKey(request.tool, request.input))
    .digest("hex");
  const runId = getWorkflowMetadata().workflowRunId;
  const id = `${runId}:${request.key}`;
  const llm = request.tool.startsWith("llm:");
  return withStepContext(async ({ db, sql }) => {
    await sql`SELECT pg_advisory_xact_lock(hashtext(${"ad-spy:budget"}))`;
    const [cached] = await db
      .select({ output: toolCache.result })
      .from(toolCache)
      .where(
        and(
          eq(toolCache.tool, request.tool),
          eq(toolCache.inputHash, hash),
          gt(toolCache.expiresAt, new Date().toISOString()),
        ),
      );
    if (cached) {
      if (
        llm
          ? Object.hasOwn(record(cached.output), "json")
          : record(cached.output).success !== false
      )
        return { status: "ok", output: cached.output };
      await db
        .delete(toolCache)
        .where(
          and(
            eq(toolCache.tool, request.tool),
            eq(toolCache.inputHash, hash),
            expression`${toolCache.result} = ${JSON.stringify(cached.output)}::jsonb`,
          ),
        );
    }
    const [existing] = await db
      .select({ id: toolCalls.id })
      .from(toolCalls)
      .where(eq(toolCalls.id, id));
    if (existing)
      return llm
        ? { status: "error", error: "This LLM call was already reserved" }
        : { status: "reserved", reservation: { id, hash } };
    if (llm) {
      const [usage] = await db
        .select({ calls: expression<number>`count(*)::int` })
        .from(toolCalls)
        .where(
          and(
            eq(toolCalls.runId, runId),
            expression`${toolCalls.tool} LIKE 'llm:%'`,
          ),
        );
      if ((usage?.calls ?? 0) >= maxLlmCallsPerRun)
        return {
          status: "error",
          error: "The per-Run LLM call limit has been reached",
        };
    }
    if (
      !fitsDailyBudget(
        request.limit,
        await spentToday(db, true),
        request.micros,
      )
    ) {
      return { status: "budget" };
    }
    await db.insert(toolCalls).values({
      id,
      runId,
      tool: request.tool,
      estimatedMicros: request.micros,
      status: "reserved",
    });
    return { status: "reserved", reservation: { id, hash } };
  });
}

/** Calls left by cancelled runs may be all that fills the budget. */
async function reserve(request: Request) {
  const state = await prepare(request);
  if (state.status !== "budget") return state;
  await settleEndedRuns();
  return prepare(request);
}

async function finish(
  request: Request,
  reservation: Reservation,
  result: Result,
  billedMicros: number | null,
  toolRunId: string | null,
  estimated = false,
) {
  "use step";
  await withStepContext(async ({ db }) => {
    const updated = await db
      .update(toolCalls)
      .set({
        status: result.status === "ok" ? "completed" : "failed",
        billedMicros,
        estimated,
        toolRunId,
      })
      .where(
        and(eq(toolCalls.id, reservation.id), eq(toolCalls.status, "reserved")),
      )
      .returning({ id: toolCalls.id });
    if (!updated.length || result.status !== "ok") return;
    const expiresAt = new Date(
      Date.now() + request.ttlMinutes * 60_000,
    ).toISOString();
    await db
      .insert(toolCache)
      .values({
        tool: request.tool,
        inputHash: reservation.hash,
        input: request.input,
        result: result.output,
        expiresAt,
      })
      .onConflictDoUpdate({
        target: [toolCache.tool, toolCache.inputHash],
        set: { input: request.input, result: result.output, expiresAt },
      });
  });
}

type LlmInput = Parameters<AppTools["llm"]>[0];

function errorResult(error: Error | WarehouseValue): Result {
  return {
    status: "error",
    error:
      error instanceof Error
        ? error.message.slice(0, 300)
        : "Provider request failed",
  };
}

function settleFailure(error: Error | WarehouseValue, estimate: number) {
  return {
    result: errorResult(error),
    ...settleLlmCost(null, estimate),
    run: typeof error === "object" ? toolRunFromError(error) : null,
  };
}

type PaidCall =
  | { kind: "tool"; name: ToolId; input: WarehouseRow }
  | { kind: "llm"; name: string; input: LlmInput };

async function invokePaid(call: PaidCall, estimate: number, id: string) {
  "use step";
  return savePendingRun(id, () => withStepContext(async ({ tools }) => {
    try {
      if (call.kind === "llm") {
        const reply = await tools.llm(call.input);
        const { json, run, billedMicros } = reply;
        const mappingReply = /^ad-spy:map-(voices|ads):/.test(call.input.idempotencyKey ?? "")
          ? readMappingReplyMetadata(reply)
          : undefined;
        const result: Result =
          json === undefined
            ? {
                status: "error",
                error: replySchemaUnavailable,
                missingSchemaReply: true,
              }
            : { status: "ok", output: { json } };
        return { result, ...settleLlmCost(billedMicros, estimate), run, mappingReply };
      }
      const { output, billedMicros, run } = await tools.call(
        call.name,
        call.input,
      );
      const result: Result =
        record(output).success === false
          ? errorResult(
              new Error("The provider returned an unsuccessful response"),
            )
          : { status: "ok", output };
      return { result, ...settleLlmCost(billedMicros, estimate), run };
    } catch (error) {
      // Throw pending errors so the platform can suspend and replay the step.
      // Send the oversized receipt as data because error serialization drops
      // the custom run and billing fields.
      const oversized =
        typeof error === "object" ? deliveryFailure(error) : null;
      if (!oversized) throw error;
      const result: Result = {
        status: "error",
        error: oversized.message(call.name),
        oversized: oversized.receipt,
      };
      return {
        result,
        ...settleLlmCost(oversized.receipt.billedMicros, estimate),
        run: oversized.receipt.run,
      };
    }
  }));
}

function readResult(reply: Result) {
  if (reply.status === "error") {
    if (reply.missingSchemaReply) throw new ReplySchemaUnavailableError();
    const error = new Error(reply.error);
    if (reply.oversized)
      Object.assign(error, reply.oversized, {
        name: "ToolResultTooLargeError",
      });
    throw error;
  }
  return reply.output;
}

function toolPrice(tool: ToolId) {
  if (tool === toolIds.homepage) return homepageMicros;
  if (tool === toolIds.exa) return exaMicros;
  return scrapeCreatorsMicros;
}

function cacheMinutes(tool: ToolId) {
  if (
    tool === toolIds.meta ||
    tool === toolIds.google ||
    tool === toolIds.linkedin
  )
    return 30;
  return 7 * 24 * 60;
}

export function paidReader(scope: string, limit: number): ReadTool {
  let index = 0;
  return async (tool, input) => {
    const request = {
      key: `${scope}:${index++}`,
      tool,
      input,
      micros: toolPrice(tool),
      limit,
      ttlMinutes: cacheMinutes(tool),
    };
    const state = await reserve(request);
    if (state.status === "budget") throw new DailyLimitError();
    if (state.status !== "reserved") return readResult(state);
    const response = await invokePaid(
      { kind: "tool", name: tool, input },
      request.micros,
      state.reservation.id,
    ).catch((error) => settleFailure(error, request.micros));
    await finish(
      request,
      state.reservation,
      response.result,
      response.billedMicros,
      response.run,
      response.estimated,
    );
    return readResult(response.result);
  };
}

export function modelRequest(
  kind: string,
  key: string,
  instructions: string,
  data: WarehouseValue,
  schema: z.ZodType,
): LlmInput {
  return {
    maxTokens: kind === "ad-tags"
      ? TOKENS_PER_TAG_BATCH
      : kind === "concepts"
        ? TOKENS_PER_CONCEPT_CALL
        : key.startsWith("map-voices:")
          ? TOKENS_PER_VOICE_BATCH
          : key.startsWith("map-ads:")
            ? TOKENS_PER_AD_BATCH
            : TOKENS_PER_CALL,
    idempotencyKey: `ad-spy:${key}`,
    schema: replySchema(schema),
    messages: [
      { role: "system", content: instructions },
      { role: "user", content: JSON.stringify(data) },
    ],
  };
}

export function askModel(kind: string, limit: number, scope = ""): Ask {
  return async (key, instructions, data, schema, mode, onReply) => {
    const input = modelRequest(kind, key, instructions, data, schema);
    const request = {
      key,
      tool: `llm:${kind}`,
      input: {
        maxTokens: input.maxTokens ?? null,
        messages: input.messages,
        schema: input.schema ?? null,
        scope,
      },
      micros: estimateRequestMicros(input),
      limit,
      ttlMinutes: 60,
    };

    const jsonOf = (output: WarehouseValue) =>
      z.object({ json: z.json() }).parse(output).json;
    const state = await reserve(request);
    if (state.status === "budget") throw new DailyLimitError();
    if (state.status !== "reserved") return jsonOf(readResult(state));

    const response = await invokePaid(
      { kind: "llm", name: kind, input },
      request.micros,
      state.reservation.id,
    ).catch((error) => settleFailure(error, request.micros));
    if ("mappingReply" in response && response.mappingReply)
      onReply?.(response.mappingReply);
    let settlement = response.result;
    if (settlement.status === "ok") {
      try {
        const json = jsonOf(settlement.output);
        if (mode === "repair") validateReply(json, schema);
        else schema.parse(json);
      } catch (error) {
        settlement = {
          status: "error",
          error: `Invalid ${kind} reply: ${error instanceof Error ? error.message.slice(0, 240) : "Validation failed"}`,
        };
      }
    }
    await finish(
      request,
      state.reservation,
      settlement,
      response.billedMicros,
      response.run,
      response.estimated,
    );
    return jsonOf(readResult(response.result));
  };
}
