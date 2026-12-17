import { FatalError } from "workflow";
import { replySchemaUnavailable, withModelRepair } from "../model-contract.js";
import { readToolError, unwrapToolResult } from "../tool-error.js";
import type { Catalog } from "../inputs.js";
import {
  approvedCatalog,
  invokeSuggestionModel,
  prepareSuggestions,
  recordSuggestionUsage,
  reserveSuggestionUsage,
  validateSuggestions,
} from "./suggest-steps.js";
import { reconcileBilling } from "./reconcile-billing.js";

export async function suggestBoards(input: {
  confirmed: true;
  attempt: string;
  fingerprint: string;
}) {
  "use workflow";
  try {
    const catalog: Catalog | null = await approvedCatalog(input);
    if (!catalog)
      throw new FatalError(
        "The warehouse metadata changed. Return to review for a fresh estimate.",
      );
    const request = {
      ...(await prepareSuggestions(catalog)),
      idempotencyKey: `dashboard-suggest:${input.attempt}`,
    };
    const checked = await withModelRepair<
      Awaited<ReturnType<typeof validateSuggestions>>
    >(request, async (modelInput, previous) => {
      const id = modelInput.idempotencyKey ?? request.idempotencyKey;
      await reserveSuggestionUsage(modelInput, input.attempt, id);
      const response = await invokeSuggestionModel(modelInput)
        .then(unwrapToolResult)
        .then(
          (value) => ({ ok: true as const, value }),
          (error) => ({
            ok: false as const,
            ...readToolError(
              error,
              "board suggestion",
              error instanceof Error
                ? error.message
                : "The model request failed",
            ),
          }),
        );
      if (!response.ok) {
        await recordSuggestionUsage(
          modelInput,
          input.attempt,
          {
            run: response.run,
            model: modelInput.model ?? "openai/gpt-4o-mini",
            billedMicros: response.billedMicros,
          },
          id,
          "failed",
        );
        throw new FatalError(response.message);
      }
      const { json, run, billedMicros, model } = response.value;
      await recordSuggestionUsage(
        modelInput,
        input.attempt,
        { run, billedMicros, model },
        id,
        json === undefined ? "failed" : "completed",
      );
      if (json === undefined) throw new FatalError(replySchemaUnavailable);
      const value = await validateSuggestions(
        json,
        catalog,
        previous !== undefined,
      );
      if ("issues" in value && previous && "issues" in previous) {
        const fallback = await validateSuggestions(
          previous.json,
          catalog,
          true,
        );
        if (!("issues" in fallback)) return { value: fallback };
      }
      return { value, invalid: "issues" in value ? value : undefined };
    });
    if (!("issues" in checked)) return checked;
    throw new FatalError(
      `Invalid board suggestions: ${checked.issues.slice(0, 250)}`,
    );
  } finally {
    await reconcileBilling(input.attempt);
  }
}
