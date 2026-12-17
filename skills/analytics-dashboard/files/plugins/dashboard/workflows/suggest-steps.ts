import {
  withStepContext,
  type AppTools,
  type StepContext,
  type WarehouseValue,
} from "@graphed/cloud-sdk";
import { and, eq } from "drizzle-orm";
import { estimateRequestMicros, settleLlmCost } from "../ai-cost.js";
import { checkModelReply } from "../model-contract.js";
import type { Catalog, Settings } from "../inputs.js";
import { refreshApprovedEstimate } from "../source-catalog.js";
import { readSetup } from "../storage.js";
import { readSuggestions, suggestionRequest } from "../suggestions.js";
import { toolCalls } from "../tables.js";
import { preserveToolResult } from "../tool-error.js";

export async function approvedCatalog(input: {
  attempt: string;
  fingerprint: string;
}) {
  "use step";
  return withStepContext(
    async ({ db, settings, tools }: StepContext<Settings>) => {
      if (!settings.suggestions)
        throw new Error("Board suggestions are disabled.");
      const { step, pending, values } = await readSetup(
        db,
        settings.defaultRange,
      );
      if (
        step !== "suggest" ||
        pending !== input.attempt ||
        !values.schema ||
        values.fingerprint !== input.fingerprint
      )
        throw new Error("Confirm the suggestion estimate in setup first.");
      const { catalog, fingerprint } = await refreshApprovedEstimate(
        values.schema,
        { db, tools },
      );
      return fingerprint === input.fingerprint ? catalog : null;
    },
  );
}

export async function prepareSuggestions(catalog: Catalog) {
  "use step";
  return suggestionRequest(catalog);
}

export async function reserveSuggestionUsage(
  request: ReturnType<typeof suggestionRequest>,
  attempt: string,
  id: string,
) {
  "use step";
  await withStepContext(async ({ db }) => {
    await db
      .insert(toolCalls)
      .values({
        runId: id,
        attempt,
        model: request.model ?? "openai/gpt-4o-mini",
        billedMicros: estimateRequestMicros(request),
        estimated: true,
        status: "reserved",
      })
      .onConflictDoNothing({ target: toolCalls.runId });
  });
}

export async function recordSuggestionUsage(
  request: ReturnType<typeof suggestionRequest>,
  attempt: string,
  result: Pick<
    Awaited<ReturnType<AppTools["llm"]>>,
    "model" | "billedMicros"
  > & { run: string | null },
  id?: string,
  status: "completed" | "failed" = "completed",
) {
  "use step";
  await withStepContext(async ({ db }) => {
    const cost = settleLlmCost(
      result.billedMicros,
      estimateRequestMicros(request),
    );
    if (id) {
      await db
        .update(toolCalls)
        .set({
          ...cost,
          model: result.model,
          toolRunId: result.run,
          status,
        })
        .where(and(eq(toolCalls.runId, id), eq(toolCalls.status, "reserved")));
    } else if (result.run) {
      await db
        .insert(toolCalls)
        .values({
          ...cost,
          runId: result.run,
          attempt,
          model: result.model,
        })
        .onConflictDoNothing({ target: toolCalls.runId });
    }
  });
}

export async function validateSuggestions(
  json: WarehouseValue,
  catalog: Catalog,
  repair = false,
) {
  "use step";
  const checked = checkModelReply(json, (reply) =>
    readSuggestions(reply, catalog, repair),
  );
  return checked.ok ? checked.value : { issues: checked.issues, json };
}

export async function invokeSuggestionModel(
  request: ReturnType<typeof suggestionRequest>,
) {
  "use step";
  return withStepContext(({ tools }) =>
    preserveToolResult(() => tools.llm(request)),
  );
}
