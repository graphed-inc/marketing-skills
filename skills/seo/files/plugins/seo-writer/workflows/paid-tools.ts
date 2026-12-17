import { oversizedToolResult, toolRunFromError } from "../tool-error.js";
import {
  withStepContext,
  type AppSql,
  type AppTools,
  type StepContext,
  type WarehouseRow,
  type WarehouseValue,
} from "@graphed/cloud-sdk";
import { z } from "zod";
import { getWorkflowMetadata } from "workflow";
import {
  estimateRequestMicros,
  formatCredits,
  microsPerCredit,
  settleLlmCost,
} from "../ai-cost.js";
import {
  normalizeBriefReply,
  salvageModelBrief,
  validateModelBrief,
} from "../brief.js";
import { readVoice } from "../brief-shared.js";
import {
  draftReplyOptions,
  salvageDraftPart,
  validateDraftPart,
} from "../draft.js";
import type { Page } from "../pages.js";
import type { WriterSettings } from "../inputs.js";
import { fitsDailyBudget, maxLlmCallsPerRun } from "../budget.js";
import {
  requestModelReply,
  replySchemaUnavailable,
  semanticRepairInstruction,
  validationFeedback,
  type RecoveredModelReply,
} from "../model-contract.js";
import { spentToday } from "../usage-storage.js";
import {
  cacheKey,
  dataForSeo,
} from "@graphed-plugins/seo-research/tool-results";

type PaidRequest = {
  projectId: string;
  key: string;
  tool: string;
  input: WarehouseRow;
  micros: number;
  ttlDays: number;
  briefCandidates?: Page[];
};
type PaidResult =
  | { status: "ok"; output: WarehouseValue }
  | { status: "budget" }
  | { status: "error"; error: string };

type LlmResult = Exclude<PaidResult, { status: "budget" }>;

async function prepare(request: PaidRequest) {
  "use step";
  const { createHash } = await import("node:crypto");
  const inputHash = createHash("sha256")
    .update(cacheKey(request.tool, request.input))
    .digest("hex");
  const runId = getWorkflowMetadata().workflowRunId;
  const id = `${runId}:${request.projectId}:${request.key}`;
  const isLlm = request.tool.startsWith("llm:");
  return withStepContext(
    async ({ sql, settings }: StepContext<WriterSettings>) => {
      const lock = `seo-writer:budget:${request.projectId}`;
      await sql`SELECT pg_advisory_xact_lock(hashtext(${lock}))`;
      const [cached] = await sql<{ output: string }>`
      SELECT result::text AS output FROM "seo-writer".tool_cache
      WHERE tool = ${request.tool} AND input_hash = ${inputHash} AND expires_at > now()
    `;
      if (cached) {
        const output = normalizeModelOutput(
          request.tool,
          z.json().parse(JSON.parse(cached.output)),
        );
        if (!isLlm || cacheable(request, output))
          return { status: "ok" as const, output };
        await sql`
          DELETE FROM "seo-writer".tool_cache
          WHERE tool = ${request.tool} AND input_hash = ${inputHash}
        `;
      }
      const [existing] =
        await sql`SELECT id FROM "seo-writer".tool_calls WHERE id = ${id}`;
      // A repeated LLM reservation may already have invoked the gateway.
      if (isLlm && existing)
        return {
          status: "error" as const,
          error: "This LLM call was already reserved",
        };
      if (!existing) {
        if (isLlm) {
          const [usage] = await sql<{ calls: number }>`
            SELECT count(*)::int AS calls FROM "seo-writer".tool_calls
            WHERE run_id = ${runId} AND tool LIKE 'llm:%'
          `;
          if ((usage?.calls ?? 0) >= maxLlmCallsPerRun)
            return {
              status: "error" as const,
              error: "The per-run LLM call limit has been reached",
            };
        }
        const spent = await spentToday(sql, request.projectId, true);
        if (!fitsDailyBudget(settings.dailyCreditLimit, spent, request.micros))
          return { status: "budget" as const };
        await sql`
        INSERT INTO "seo-writer".tool_calls (id, project_id, run_id, tool, estimated_micros, status)
        VALUES (${id}, ${request.projectId}, ${runId}, ${request.tool}, ${request.micros}::bigint, 'reserved')
      `;
      }
      return { status: "reserved" as const, id, inputHash };
    },
  );
}

function validateModelOutput(request: PaidRequest, value: WarehouseValue) {
  if (request.tool === "llm:writer-brief")
    return validateModelBrief(value, request.briefCandidates);
  if (request.tool.startsWith("llm:writer-draft-")) {
    const messages = z
      .array(z.object({ content: z.string() }))
      .parse(request.input.messages);
    return validateDraftPart(
      value,
      messages[1]?.content ?? "",
      request.tool.slice("llm:writer-draft-".length),
    );
  }
  return readVoice(value);
}

function salvageModelOutput(request: PaidRequest, values: WarehouseValue[]) {
  if (request.tool === "llm:writer-brief")
    return salvageModelBrief(values, request.briefCandidates);
  if (!request.tool.startsWith("llm:writer-draft-")) return null;
  const messages = z
    .array(z.object({ content: z.string() }))
    .parse(request.input.messages);
  return salvageDraftPart(
    values,
    messages[1]?.content ?? "",
    request.tool.slice("llm:writer-draft-".length),
  );
}

const modelOutput = z.union([
  z.object({
    json: z.json(),
    model: z.string(),
    warnings: z.array(z.string()).optional(),
  }),
  z.object({
    text: z.string(),
    model: z.string(),
    warnings: z.array(z.string()).optional(),
  }),
]);

function normalizeModelOutput(
  tool: string,
  output: WarehouseValue,
): WarehouseValue {
  if (
    tool === "llm:writer-brief" &&
    output !== null &&
    typeof output === "object" &&
    !Array.isArray(output) &&
    output.json !== undefined
  )
    return { ...output, json: normalizeBriefReply(output.json) };
  return output;
}

function modelValue(output: z.output<typeof modelOutput>) {
  return "json" in output ? output.json : output.text;
}

function cacheable(request: PaidRequest, output: WarehouseValue) {
  try {
    if (request.tool.startsWith("llm:")) {
      const reply = modelOutput.parse(output);
      if (Boolean(request.input.schema) !== "json" in reply) return false;
      const value = modelValue(reply);
      if (reply.warnings) {
        if (!salvageModelOutput(request, [value])) return false;
      } else validateModelOutput(request, value);
    } else dataForSeo(output);
    return true;
  } catch {
    return false;
  }
}

async function finish(
  request: PaidRequest,
  reservation: { id: string; inputHash: string },
  result: PaidResult,
  billedMicros: number | null,
  toolRunId: string | null,
  estimated = false,
  cacheInputHash = reservation.inputHash,
) {
  "use step";
  return withStepContext(async ({ sql }) => {
    const recorded = await sql`
      UPDATE "seo-writer".tool_calls SET status = ${result.status === "ok" ? "completed" : "failed"},
        billed_micros = ${billedMicros}::bigint, tool_run_id = ${toolRunId}, estimated = ${estimated}
      WHERE id = ${reservation.id} AND status = 'reserved' RETURNING id
    `;
    if (
      !recorded.length ||
      result.status !== "ok" ||
      !cacheable(request, result.output)
    )
      return;
    await writeToolCache(sql, request, cacheInputHash, result.output);
  });
}

async function writeToolCache(
  sql: AppSql,
  request: PaidRequest,
  inputHash: string,
  output: WarehouseValue,
) {
  const expiresAt = new Date(
    Date.now() + request.ttlDays * 86_400_000,
  ).toISOString();
  await sql`
    INSERT INTO "seo-writer".tool_cache (tool, input_hash, result, expires_at)
    VALUES (${request.tool}, ${inputHash},
      ${JSON.stringify(output)}::jsonb, ${expiresAt}::timestamptz)
    ON CONFLICT (tool, input_hash) DO UPDATE SET result = excluded.result, expires_at = excluded.expires_at
    WHERE "seo-writer".tool_cache.expires_at < excluded.expires_at
  `;
}

async function cacheRecoveredSections(
  request: PaidRequest,
  inputHash: string,
  output: WarehouseValue,
) {
  "use step";
  if (!cacheable(request, output)) return;
  await withStepContext(({ sql }) =>
    writeToolCache(sql, request, inputHash, output),
  );
}

function errorResult(): LlmResult {
  return { status: "error", error: "The external tool request failed" };
}

function paidFailure(request: PaidRequest, error: object | null | undefined) {
  const oversized = oversizedToolResult(error);
  if (!oversized)
    return {
      result: errorResult(),
      ...settleLlmCost(null, request.micros),
      toolRunId: toolRunFromError(error),
      oversized: false,
      missingSchemaReply: false,
    };

  const { billedMicros, run } = oversized;
  const charge =
    billedMicros === null
      ? "charge pending"
      : `billed ${formatCredits(billedMicros / microsPerCredit)} credits`;
  return {
    result: {
      status: "error" as const,
      error: `The ${request.tool} result was too large to deliver (run ${run}, ${charge}). Request fewer rows and retry.`,
    },
    ...settleLlmCost(billedMicros, request.micros),
    toolRunId: run,
    oversized: true,
    missingSchemaReply: false,
  };
}

function settleToolError(request: PaidRequest, error: object | null) {
  // The runtime turns this signal into a durable wait and resumes the same tool run.
  if (error instanceof Error && error.name === "ToolPendingError") throw error;
  // Preserve the charge before the workflow serializes the error.
  return paidFailure(request, error);
}

async function invokeTool(request: PaidRequest) {
  "use step";
  return withStepContext(async ({ tools }) => {
    try {
      const tool = await tools.call(request.tool, request.input);
      return {
        result: cacheable(request, tool.output)
          ? ({ status: "ok", output: tool.output } as const)
          : errorResult(),
        ...settleLlmCost(tool.billedMicros, request.micros),
        toolRunId: tool.run,
      };
    } catch (error) {
      return settleToolError(request, typeof error === "object" ? error : null);
    }
  });
}

export async function cachedToolCall(
  request: PaidRequest,
): Promise<PaidResult> {
  const reservation = await prepare(request);
  if (reservation.status !== "reserved") return reservation;
  const response = await invokeTool(request).catch((error) =>
    paidFailure(request, typeof error === "object" ? error : null),
  );
  await finish(
    request,
    reservation,
    response.result,
    response.billedMicros,
    response.toolRunId,
    response.estimated,
  );
  return response.result;
}

type LlmInput = Parameters<AppTools["llm"]>[0];

async function invokeLlm(input: LlmInput, request: PaidRequest) {
  "use step";
  return withStepContext(async ({ tools }) => {
    try {
      const { text, json, model, run, billedMicros } = await tools.llm(input);
      const missingSchemaReply = Boolean(input.schema) && json === undefined;
      const result: LlmResult = input.schema
        ? json === undefined
          ? { status: "error", error: replySchemaUnavailable }
          : {
              status: "ok",
              output: normalizeModelOutput(request.tool, { json, model }),
            }
        : { status: "ok", output: { text, model } };
      return {
        result,
        ...settleLlmCost(billedMicros, request.micros),
        toolRunId: run,
        oversized: false,
        missingSchemaReply,
      };
    } catch (error) {
      return settleToolError(request, typeof error === "object" ? error : null);
    }
  });
}

export async function cachedLlmCall(
  request: Omit<PaidRequest, "input" | "micros"> & { revision?: string },
  input: LlmInput,
) {
  function paidRequest(modelInput: LlmInput, key: string): PaidRequest {
    return {
      ...request,
      key,
      micros: estimateRequestMicros(modelInput),
      input: {
        model: modelInput.model ?? null,
        maxTokens: modelInput.maxTokens ?? null,
        messages: modelInput.messages,
        ...(modelInput.schema && { schema: modelInput.schema }),
        revision: request.revision ?? null,
        projectId: request.projectId,
        ...(request.briefCandidates && {
          briefCandidates: request.briefCandidates.map(({ url, sources }) => ({
            url,
            sources,
          })),
        }),
      },
    };
  }
  const original = {
    ...input,
    idempotencyKey:
      input.idempotencyKey ?? `seo-writer:${request.projectId}:${request.key}`,
  };
  const first = paidRequest(original, request.key);
  function invalid(error: Error): LlmResult {
    const issues = validationFeedback(error);
    return {
      status: "error",
      error: `Invalid ${request.tool} response: ${issues.slice(0, 220)}`,
    };
  }

  function recoveredOutput(result: PaidResult, recovered: RecoveredModelReply) {
    return result.status === "ok"
      ? {
          status: "ok" as const,
          output: {
            ...z.object({ model: z.string() }).parse(result.output),
            ...(input.schema
              ? { json: recovered.value }
              : { text: recovered.value }),
            warnings: recovered.warnings,
          },
        }
      : result;
  }

  let originalInputHash: string | undefined;
  const outcome = await requestModelReply(
    original,
    async (modelInput, repair) => {
      const current = repair
        ? paidRequest(modelInput, `${request.key}:repair`)
        : first;
      const reservation = await prepare(current);
      if (reservation.status !== "reserved") return { result: reservation };
      const response = await invokeLlm(modelInput, current).catch((error) =>
        paidFailure(current, typeof error === "object" ? error : null),
      );
      const { result, billedMicros, toolRunId, estimated } = response;
      if (!repair) originalInputHash = reservation.inputHash;
      if (result.status === "error") {
        await finish(
          current,
          reservation,
          result,
          billedMicros,
          toolRunId,
          estimated,
        );
        return {
          result,
          warning: response.oversized ? result.error : undefined,
          terminal: response.missingSchemaReply,
        };
      }
      return {
        result,
        value: modelValue(modelOutput.parse(result.output)),
        settle: (error: Error | null, recovered?: RecoveredModelReply) =>
          finish(
            current,
            reservation,
            error
              ? invalid(error)
              : recovered
                ? recoveredOutput(result, recovered)
                : result,
            billedMicros,
            toolRunId,
            estimated,
            // A validated repair satisfies the original request on later runs.
            originalInputHash,
          ),
      };
    },
    (value) => validateModelOutput(first, value),
    (values) => salvageModelOutput(first, values),
    request.tool === "llm:writer-brief"
      ? { repairInstruction: semanticRepairInstruction }
      : draftReplyOptions(request.tool.slice("llm:writer-draft-".length)),
  );
  if (outcome.status === "invalid") return invalid(outcome.error);
  if (outcome.status === "salvaged") {
    const result = recoveredOutput(outcome.result, outcome);
    if (
      "repairUnavailable" in outcome &&
      originalInputHash &&
      result.status === "ok"
    )
      await cacheRecoveredSections(first, originalInputHash, result.output);
    if ("repairWarning" in outcome && outcome.repairWarning)
      return recoveredOutput(outcome.result, {
        ...outcome,
        warnings: [...outcome.warnings, outcome.repairWarning],
      });
    return result;
  }
  return outcome.result;
}
