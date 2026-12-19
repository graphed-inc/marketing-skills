import { cachedKeywordCount, countsSaved } from "../keyword-count-observations.js";
import { oversizedToolResult } from "../tool-error.js";
import {
  withStepContext,
  type AppSql,
  type ToolRun,
  type WarehouseRow,
} from "@graphed/cloud-sdk";
import {
  createHook,
  FatalError,
  getStepMetadata,
  getWorkflowMetadata,
  sleep,
} from "workflow";
import {
  cacheExpiresAt,
  cacheKey,
  validateToolOutput,
  researchToolCost,
} from "../tool-results.js";

async function fingerprint(tool: string, input: WarehouseRow) {
  const { createHash } = await import("node:crypto");
  return createHash("sha256").update(cacheKey(tool, input)).digest("hex");
}

async function readCachedTool(tool: string, input: WarehouseRow) {
  "use step";
  const inputHash = await fingerprint(tool, input);
  return withStepContext(async ({ sql }) => {
    const [cached] = await sql<{ output: string }>`
      SELECT result::text AS output FROM tool_cache
      WHERE tool = ${tool} AND input_hash = ${inputHash} AND expires_at > now()
    `;
    if (!cached) return null;
    const { z } = await import("zod");
    return { output: z.json().parse(JSON.parse(cached.output)) };
  });
}

function cacheable(tool: string, response: ToolRun) {
  try {
    validateToolOutput(tool, response.output);
    return true;
  } catch {
    // The tool can return a failed task inside a ready response.
    return false;
  }
}

async function insertToolCall(
  sql: AppSql,
  projectId: string,
  tool: string,
  input: WarehouseRow,
  receipt: ToolRun,
) {
  const { workflowRunId } = getWorkflowMetadata();
  const cost = researchToolCost(tool, input, receipt);
  await sql`
    INSERT INTO tool_calls (tool_run_id, run_id, project_id, tool, billed_micros, estimated)
    VALUES (${receipt.run}, ${workflowRunId}, ${projectId}, ${tool}, ${cost.billedMicros}::bigint, ${cost.estimated})
    ON CONFLICT (tool_run_id) DO NOTHING
  `;
}

async function startPaidTool(
  projectId: string,
  tool: string,
  input: WarehouseRow,
) {
  "use step";
  const { workflowRunId } = getWorkflowMetadata();
  const { stepId } = getStepMetadata();
  return withStepContext(async ({ tools, sql }) => {
    let run: string;
    try {
      // A retried step must not start (and bill) a second run.
      const handle = await tools.call.start(tool, input, {
        idempotencyKey: `seo-research:${workflowRunId}:${stepId}`,
      });
      run = handle.run;
    } catch (error) {
      const oversized = oversizedToolResult(tool, error);
      if (oversized) {
        await insertToolCall(sql, projectId, tool, input, {
          ...oversized,
          output: null,
        });
        return { error: oversized.message };
      }
      if (!(error instanceof Error)) throw error;
      const id = Reflect.get(error, "toolRunId") ?? Reflect.get(error, "run");
      if (typeof id !== "string" || !id) throw error;
      const billed = Reflect.get(error, "billedMicros");
      await insertToolCall(sql, projectId, tool, input, {
        run: id,
        billedMicros:
          typeof billed === "number" && Number.isFinite(billed) ? billed : null,
        output: null,
      });
      return { error: error.message };
    }
    await insertToolCall(sql, projectId, tool, input, {
      run,
      billedMicros: null,
      output: null,
    });
    return { run };
  });
}

async function readPaidTool(run: string, tool: string) {
  "use step";
  return withStepContext(async ({ tools }) => {
    try {
      return await tools.run(run).status();
    } catch (error) {
      const oversized = oversizedToolResult(tool, error);
      if (!oversized) throw error;
      return { status: "oversized" as const, ...oversized };
    }
  });
}

async function recordPaidTool(
  projectId: string,
  tool: string,
  input: WarehouseRow,
  response: ToolRun,
  deliverable = true,
) {
  "use step";
  const inputHash = await fingerprint(tool, input);
  const expiresAt = new Date(cacheExpiresAt(tool, Date.now())).toISOString();
  const cost = researchToolCost(tool, input, response);
  await withStepContext(async ({ sql }) => {
    await sql`
      UPDATE tool_calls
      SET billed_micros = ${cost.billedMicros}::bigint, estimated = ${cost.estimated}
      WHERE tool_run_id = ${response.run} AND estimated
    `;
    if (!deliverable || !cacheable(tool, response)) return;
    const observation = cachedKeywordCount(tool, input, response.output);
    if (observation) await countsSaved(sql);
    await sql`
      WITH cached AS (
        INSERT INTO tool_cache (tool, input_hash, input, result, expires_at)
        VALUES (${tool}, ${inputHash}, ${JSON.stringify(input)}::jsonb,
                ${JSON.stringify(response.output)}::jsonb, ${expiresAt}::timestamptz)
        ON CONFLICT (tool, input_hash) DO UPDATE
        SET result = excluded.result, expires_at = excluded.expires_at
        WHERE tool_cache.expires_at < excluded.expires_at
        RETURNING input_hash, expires_at
      )
      INSERT INTO keyword_count_observations AS saved
        (domain, location, language, source, filters, input_hash, count, recency, expires_at)
      SELECT ${observation?.domain ?? null}, ${observation?.location ?? null}::int,
        ${observation?.language ?? null}, ${observation?.source ?? null}, ${observation?.filters ?? null}::jsonb,
        input_hash, ${observation?.count ?? null}::double precision, expires_at, expires_at
      FROM cached WHERE ${observation !== null}
      ON CONFLICT (domain, location, language, source, filters, input_hash)
      DO UPDATE SET count = excluded.count, recency = excluded.recency, expires_at = excluded.expires_at
      WHERE saved.recency < excluded.recency
    `;
  });
}

/** Persist spend before the workflow reads the tool result. */
export async function cachedToolCall(
  projectId: string,
  tool: string,
  input: WarehouseRow,
) {
  const cached = await readCachedTool(tool, input);
  if (cached) return cached;
  const started = await startPaidTool(projectId, tool, input);
  if (started.error !== undefined) throw new FatalError(started.error);
  let response = await readPaidTool(started.run, tool);
  while (response.status === "pending") {
    // The platform resumes `tool:<run>` when the run finishes; the timer is a
    // fallback so a missed resume costs a short wait, not a stuck Run.
    using completion = createHook({ token: `tool:${started.run}` });
    await Promise.race([completion, sleep("30s")]);
    response = await readPaidTool(started.run, tool);
  }
  if (response.status === "oversized") {
    await recordPaidTool(
      projectId,
      tool,
      input,
      { ...response, output: null },
      false,
    );
    throw new FatalError(response.message);
  }
  if (response.status === "failed") throw new FatalError(response.error);
  const receipt = {
    run: response.run,
    billedMicros: response.billedMicros,
    output: response.output,
  };
  await recordPaidTool(projectId, tool, input, receipt);
  return receipt;
}
