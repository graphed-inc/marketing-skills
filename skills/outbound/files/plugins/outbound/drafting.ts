import { replySchemaUnavailable } from "./model-contract.js";
import { readToolError } from "./tool-error.js";
import type { AppTools, LlmRequest } from "@graphed/cloud-sdk";

export type InvokeLlm = (request: LlmRequest) => ReturnType<AppTools["llm"]>;
export function invokeDraftModel(request: LlmRequest, llm: InvokeLlm) {
  return llm(request).then(
    (result) =>
      request.schema && result.json === undefined
        ? {
            ok: false as const,
            message: replySchemaUnavailable,
            run: result.run,
            billedMicros: result.billedMicros,
          }
        : result,
    (error) => ({
      ok: false as const,
      ...readToolError(error, "model", "Model request failed"),
    }),
  );
}
