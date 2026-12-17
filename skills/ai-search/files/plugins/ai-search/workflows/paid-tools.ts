import {
  oversizedResult,
  oversizedToolResult,
  toolRunFromError,
} from "../tool-error.js";
import {
  withStepContext,
  type AppTools,
  type AppSql,
  type WarehouseRow,
  type WarehouseValue,
} from "@graphed/cloud-sdk";
import { z } from "zod";
import { getWorkflowMetadata } from "workflow";
import { estimateRequestMicros, settleLlmCost } from "../ai-cost.js";
import { keywordPlan, keywordSelection } from "../keywords.js";
import {
  draftCompetitorAllowed,
  draftSchema,
  suggestions,
} from "../setup-model-schemas.js";
import {
  normalizeModelReply,
  recoverModelItems,
  replySchemaUnavailable,
  structuralSchema,
} from "../model-contract.js";
import { isBranded, readAnswerModel, reading } from "../analyze.js";
import { promptKey } from "../projects.js";
import { lockProject } from "../projects.js";
import { fitsDailyBudget, maxLlmCallsPerRun } from "../budget.js";
import { spentToday } from "../usage-storage.js";
import { cacheKey, dataForSeo } from "../tool-results.js";

type PaidRequest = {
  projectId: string;
  key: string;
  tool: string;
  input: WarehouseRow;
  micros: number;
  ttlDays: number;
};
type PaidResult =
  | { status: "ok"; output: WarehouseValue }
  | { status: "budget" }
  | { status: "error"; error: string };

type LlmResult = Exclude<PaidResult, { status: "budget" }>;

const schemas: Partial<Record<string, z.ZodType>> = {
  "llm:answer-read": reading,
  "llm:brand-draft": draftSchema,
  "llm:keyword-plan": keywordPlan,
  "llm:keyword-picks": keywordSelection,
  "llm:write-prompts": suggestions,
};

function requestContext(input: LlmInput) {
  const message = input.messages.find(({ role }) => role === "user")?.content;
  if (typeof message !== "string") return {};
  try {
    return z
      .object({
        seeds: z.array(z.string()).optional(),
        count: z.number().int().positive().optional(),
        domain: z.string().optional(),
        brand: z.string().optional(),
        aliases: z.array(z.string()).optional(),
        competitors: draftSchema.shape.competitors.optional(),
        questions: z.array(z.string()).optional(),
        previous: z.array(z.string()).optional(),
        candidates: z.array(z.json()).optional(),
        facts: z.array(z.string()).optional(),
        answer: z.string().optional(),
      })
      .parse(JSON.parse(message));
  } catch {
    return {};
  }
}

function readLlmReply(tool: string, json: WarehouseValue, input: LlmInput) {
  const schema = schemas[tool];
  if (!schema) throw new Error("No structured reply schema");
  const context = requestContext(input);
  if (tool === "llm:answer-read") {
    const read = readAnswerModel(json, {
      facts: context.facts ?? [],
      answer: context.answer ?? "",
    });
    return { json: read.value, warning: read.warning };
  }
  const key = (item: WarehouseValue) => String(item).toLowerCase();
  const bounded = (item: WarehouseValue, size: number | undefined) =>
    typeof item === "number" && (size === undefined || item < size);
  const brand = {
    domain: context.domain ?? "",
    brand: context.brand ?? "",
    aliases: context.aliases ?? [],
    competitors: context.competitors ?? [],
    facts: context.facts ?? [],
  };
  const competitors = draftSchema.shape.competitors.element;
  const rules = {
    aliases: { key, max: 20 },
    competitors: {
      max: 6,
      key: (item: WarehouseValue) => {
        const { domain, name } = competitors.parse(item);
        return [`domain:${domain}`, `name:${name.toLowerCase()}`];
      },
      accepts: (item: WarehouseValue) =>
        draftCompetitorAllowed(brand, competitors.parse(item)),
    },
    topics: { key, max: 20 },
    facts: { key, max: 20 },
    seeds: { key, max: 8 },
    combos: { key, max: 40 },
    keep: {
      max: 5,
      accepts: (item: WarehouseValue) =>
        bounded(item, context.questions?.length),
    },
    prompts: {
      max: context.count ?? 10,
      key: (item: WarehouseValue) =>
        promptKey(suggestions.shape.prompts.element.parse(item).text),
      accepts: (item: WarehouseValue) => {
        const { text } = suggestions.shape.prompts.element.parse(item);
        return (
          !isBranded(brand, text) &&
          !context.previous?.some(
            (previous) => promptKey(previous) === promptKey(text),
          )
        );
      },
    },
    picks: {
      max: context.count ?? 60,
      key: (item: WarehouseValue) =>
        String(keywordSelection.shape.picks.element.parse(item).index),
      accepts: (item: WarehouseValue) =>
        bounded(
          keywordSelection.shape.picks.element.parse(item).index,
          context.candidates?.length,
        ),
    },
  };
  const modelSchema =
    tool === "llm:brand-draft"
      ? draftSchema.extend({
          competitors: z.array(draftSchema.shape.competitors.element),
        })
      : schema;
  const { value, warnings } = recoverModelItems(
    normalizeModelReply(json, schema),
    modelSchema,
    rules,
  );
  const parsed = z.record(z.string(), z.json()).parse(value);
  const hasItems = (items: WarehouseValue | undefined) =>
    Array.isArray(items) && items.length > 0;
  const usable =
    tool === "llm:keyword-plan"
      ? Boolean(context.seeds?.length) ||
        hasItems(parsed.seeds) ||
        hasItems(parsed.combos)
      : tool === "llm:keyword-picks"
        ? hasItems(parsed.picks)
        : tool === "llm:write-prompts"
          ? hasItems(parsed.prompts) || hasItems(parsed.keep)
          : true;
  if (!usable) throw new Error("The model returned no usable items");
  return { json: parsed, warning: warnings.join(" ") };
}

const llmReply = z.object({
  text: z.string(),
  model: z.string(),
  json: z.json().optional(),
  warning: z.string().optional(),
});

function cacheableLlmOutput(request: PaidRequest, output: WarehouseValue) {
  const reply = llmReply.safeParse(output);
  return (
    reply.success &&
    (request.input.schema === undefined
      ? Boolean(reply.data.text.trim())
      : reply.data.json !== undefined)
  );
}

async function prepare(request: PaidRequest) {
  "use step";
  const { createHash } = await import("node:crypto");
  const inputHash = createHash("sha256")
    .update(cacheKey(request.tool, request.input))
    .digest("hex");
  const runId = getWorkflowMetadata().workflowRunId;
  const id = `${runId}:${request.projectId}:${request.key}`;
  const isLlm = request.tool.startsWith("llm:");
  return withStepContext(async ({ sql }) => {
    const project = await lockProject(sql, request.projectId);
    const [cached] = await sql<{ output: string }>`
      SELECT result::text AS output FROM "ai-search".tool_cache
      WHERE tool = ${request.tool} AND input_hash = ${inputHash} AND expires_at > now()
    `;
    if (cached) {
      const output = z.json().parse(JSON.parse(cached.output));
      if (!isLlm || cacheableLlmOutput(request, output))
        return { status: "ok" as const, output };
      await sql`
        DELETE FROM "ai-search".tool_cache
        WHERE tool = ${request.tool} AND input_hash = ${inputHash}
          AND result = ${cached.output}::jsonb
      `;
    }
    const [existing] =
      await sql`SELECT id FROM "ai-search".tool_calls WHERE id = ${id}`;
    // A repeated LLM reservation may already have invoked the gateway.
    if (isLlm && existing)
      return {
        status: "error" as const,
        error: "This LLM call was already reserved",
      };
    if (!existing) {
      if (isLlm) {
        const [usage] = await sql<{ calls: number }>`
          SELECT count(*)::int AS calls FROM "ai-search".tool_calls
          WHERE run_id = ${runId} AND tool LIKE 'llm:%'
        `;
        if ((usage?.calls ?? 0) >= maxLlmCallsPerRun)
          return {
            status: "error" as const,
            error: "The per-run LLM call limit has been reached",
          };
      }
      const spent = await spentToday(sql, request.projectId, true);
      if (!fitsDailyBudget(project.dailyCreditLimit, spent, request.micros))
        return { status: "budget" as const };
      await sql`
        INSERT INTO "ai-search".tool_calls (id, project_id, run_id, tool, estimated_micros, status)
        VALUES (${id}, ${request.projectId}, ${runId}, ${request.tool}, ${request.micros}::bigint, 'reserved')
      `;
    }
    return { status: "reserved" as const, id, inputHash };
  });
}

function cacheable(tool: string, output: WarehouseValue) {
  if (!tool.startsWith("dataforseo:")) return true;
  try {
    dataForSeo(output);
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
) {
  "use step";
  return withStepContext(async ({ sql }) => {
    const recorded = await sql`
      UPDATE "ai-search".tool_calls SET status = ${result.status === "ok" ? "completed" : "failed"},
        billed_micros = ${billedMicros}::bigint, tool_run_id = ${toolRunId}, estimated = ${estimated}
      WHERE id = ${reservation.id} AND status = 'reserved' RETURNING id
    `;
    if (!recorded.length) return false;
    if (
      !request.tool.startsWith("llm:") &&
      result.status === "ok" &&
      cacheable(request.tool, result.output)
    )
      await writeCache(sql, request, reservation.inputHash, result.output);
    return true;
  });
}

async function writeCache(
  sql: AppSql,
  request: PaidRequest,
  inputHash: string,
  output: WarehouseValue,
) {
  const expiresAt = new Date(
    Date.now() + request.ttlDays * 86_400_000,
  ).toISOString();
  await sql`
    INSERT INTO "ai-search".tool_cache (tool, input_hash, input, result, expires_at)
    VALUES (${request.tool}, ${inputHash}, ${JSON.stringify(request.input)}::jsonb,
      ${JSON.stringify(output)}::jsonb, ${expiresAt}::timestamptz)
    ON CONFLICT (tool, input_hash) DO UPDATE SET result = excluded.result, expires_at = excluded.expires_at
    WHERE "ai-search".tool_cache.expires_at < excluded.expires_at
  `;
}

async function cacheLlmOutput(
  request: PaidRequest,
  inputHash: string,
  output: WarehouseValue,
) {
  "use step";
  if (!cacheableLlmOutput(request, output)) return;
  return withStepContext(({ sql }) =>
    writeCache(sql, request, inputHash, output),
  );
}

function failedCall(
  tool: string,
  error: Error | WarehouseValue,
  estimatedMicros: number,
) {
  const oversized = oversizedToolResult(tool, error);
  const result: LlmResult = {
    status: "error",
    error:
      oversized?.message ??
      (error instanceof Error
        ? error.message.slice(0, 300)
        : "Tool request failed"),
  };
  return {
    result,
    ...settleLlmCost(oversized?.billedMicros ?? null, estimatedMicros),
    toolRunId:
      oversized?.run ??
      toolRunFromError(typeof error === "object" ? error : null),
  };
}

// Return paid delivery failures as data before the workflow serializes the step.
async function deliver<T>(call: () => Promise<T>) {
  try {
    return { output: await call() };
  } catch (error) {
    const oversized = oversizedResult.safeParse(error);
    if (!oversized.success) throw error;
    return { oversized: oversized.data };
  }
}

async function deliverTool(
  tool: string,
  input: WarehouseRow,
  idempotencyKey: string,
) {
  "use step";
  return withStepContext(({ tools }) =>
    deliver(() => tools.call(tool, input, { idempotencyKey })),
  );
}

export async function cachedToolCall(
  request: PaidRequest,
): Promise<PaidResult> {
  const reservation = await prepare(request);
  if (reservation.status !== "reserved") return reservation;
  const response = await deliverTool(
    request.tool,
    request.input,
    `ai-search:${reservation.id}`,
  ).then(
    (delivery) => {
      if (delivery.oversized)
        return failedCall(request.tool, delivery.oversized, request.micros);
      const tool = delivery.output;
      return {
        result: cacheable(request.tool, tool.output)
          ? ({ status: "ok", output: tool.output } as const)
          : ({
              status: "error",
              error: "The provider returned an unsuccessful response",
            } as const),
        ...settleLlmCost(tool.billedMicros, request.micros),
        toolRunId: tool.run,
      };
    },
    (error) => failedCall(request.tool, error, request.micros),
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

async function deliverModel(input: LlmInput) {
  "use step";
  return withStepContext(({ tools }) => deliver(() => tools.llm(input)));
}

async function invokeLlm(
  tool: string,
  input: LlmInput,
  estimatedMicros: number,
) {
  return await deliverModel(input).then(
    (delivery) => {
      if (delivery.oversized)
        return failedCall(tool, delivery.oversized, estimatedMicros);
      const { text, model, json, run, billedMicros } = delivery.output;
      const receipt = {
        ...settleLlmCost(billedMicros, estimatedMicros),
        toolRunId: run,
      };
      if (input.schema && json === undefined)
        return {
          result: { status: "error" as const, error: replySchemaUnavailable },
          ...receipt,
        };
      let result: LlmResult;
      try {
        const output = input.schema
          ? { model, text, ...readLlmReply(tool, z.json().parse(json), input) }
          : { model, text };
        result = { status: "ok", output };
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "No usable items";
        result = {
          status: "error",
          error: `Invalid ${tool} response: ${message.slice(0, 220)}`,
        };
      }
      return { result, ...receipt };
    },
    (error) => failedCall(tool, error, estimatedMicros),
  );
}

export async function cachedLlmCall(
  request: Omit<PaidRequest, "input" | "micros">,
  input: LlmInput,
) {
  const schema = schemas[request.tool];
  const modelInput = schema
    ? {
        ...input,
        schema: input.schema ?? structuralSchema(schema),
        idempotencyKey:
          input.idempotencyKey ??
          `ai-search:${request.projectId}:${request.key}`,
      }
    : input;
  const paid = {
    ...request,
    micros: estimateRequestMicros(modelInput),
    input: {
      model: modelInput.model ?? null,
      maxTokens: modelInput.maxTokens ?? null,
      messages: modelInput.messages,
      ...(modelInput.schema ? { schema: modelInput.schema } : {}),
    },
  };
  const reservation = await prepare(paid);
  if (reservation.status !== "reserved") return reservation;
  const { result, billedMicros, toolRunId, estimated } = await invokeLlm(
    request.tool,
    modelInput,
    paid.micros,
  );
  const recorded = await finish(
    paid,
    reservation,
    result,
    billedMicros,
    toolRunId,
    estimated,
  );
  // Cache failures must not roll back the paid usage row.
  if (recorded && result.status === "ok")
    await cacheLlmOutput(paid, reservation.inputHash, result.output).catch(
      () => undefined,
    );
  return result;
}
