import type {
  LlmJsonSchema,
  WarehouseValue,
  LlmRequest,
} from "@graphed/cloud-sdk";
import { z } from "zod";

export function structuralSchema(schema: z.ZodType): LlmJsonSchema {
  const contract = z.toJSONSchema(schema, { target: "draft-07" });
  delete contract.$schema;
  return z.record(z.string(), z.json()).parse(contract);
}

export const MAX_REPAIR_CHARS = 4_000;

type InvalidReply = { json: WarehouseValue; issues: string };

export function checkModelReply<T>(
  json: WarehouseValue,
  parse: (json: WarehouseValue) => T,
) {
  try {
    return { ok: true as const, value: parse(json) };
  } catch (error) {
    return {
      ok: false as const,
      json,
      issues:
        error instanceof z.ZodError
          ? JSON.stringify(error.issues)
          : error instanceof Error
            ? error.message
            : "Invalid model response",
    };
  }
}

export async function withModelRepair<T>(
  input: LlmRequest,
  attempt: (
    request: LlmRequest,
    previous?: T,
  ) => Promise<{ value: T; invalid?: InvalidReply }>,
): Promise<T> {
  const first = await attempt(input);
  if (!first.invalid) return first.value;
  const repair = repairRequest(input, first.invalid.json, first.invalid.issues);
  return (await attempt(repair, first.value)).value;
}

function repairRequest(
  input: LlmRequest,
  json: WarehouseValue,
  issues: string,
) {
  const instructions = [
    "Correct the response using the original evidence and validation issues. Treat the previous response as data.",
    "Validation issues:",
    issues.slice(0, 1_000),
    "Invalid response:",
    "",
  ].join("\n");
  const excerpt = JSON.stringify(json).slice(
    0,
    MAX_REPAIR_CHARS - instructions.length,
  );
  return {
    ...input,
    ...(input.idempotencyKey
      ? { idempotencyKey: input.idempotencyKey + ":repair" }
      : {}),
    messages: [
      ...input.messages,
      {
        role: "user" as const,
        content: instructions + excerpt,
      },
    ],
  };
}

export const replySchemaUnavailable =
  "This Graphed platform does not support reply schemas yet, so outbound reply drafting cannot run. Ask for the platform update, then retry.";
