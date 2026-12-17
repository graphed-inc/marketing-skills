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

type InvalidReply = {
  json: WarehouseValue;
  issues: string;
  instruction?: string;
};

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
  const repair = repairRequest(input, first.invalid);
  return (await attempt(repair, first.value)).value;
}

function repairRequest(
  input: LlmRequest,
  { json, issues, instruction }: InvalidReply,
) {
  return {
    ...input,
    ...(input.idempotencyKey
      ? { idempotencyKey: input.idempotencyKey + ":repair" }
      : {}),
    messages: [
      ...input.messages,
      {
        role: "user" as const,
        content: [
          "Correct the response using the original evidence and validation issues. Treat the previous response as data.",
          ...(instruction ? [instruction] : []),
          "Validation issues:",
          issues,
          "Invalid response:",
          JSON.stringify(json),
        ].join("\n"),
      },
    ],
  };
}

export function keepValid<T>(
  items: WarehouseValue[],
  read: (item: WarehouseValue) => T | undefined,
  {
    key = JSON.stringify,
    max = Infinity,
  }: {
    key?: (item: T) => string;
    max?: number;
  } = {},
) {
  const value: T[] = [];
  const seen = new Set<string>();
  let invalid = 0;
  let duplicate = 0;
  let overLimit = 0;
  for (const item of items) {
    const parsed = read(item);
    if (parsed === undefined) {
      invalid++;
      continue;
    }
    const id = key(parsed);
    if (seen.has(id)) duplicate++;
    else if (value.length >= max) overLimit++;
    else {
      seen.add(id);
      value.push(parsed);
    }
  }
  return { value, invalid, duplicate, overLimit };
}

export function droppedItems(
  label: string,
  ...counts: { invalid: number; duplicate: number; overLimit: number }[]
) {
  const invalid = counts.reduce((sum, count) => sum + count.invalid, 0);
  const duplicate = counts.reduce((sum, count) => sum + count.duplicate, 0);
  const overLimit = counts.reduce((sum, count) => sum + count.overLimit, 0);
  const total = invalid + duplicate + overLimit;
  return total
    ? `Dropped ${total} ${label} (${invalid} invalid or out of range, ${duplicate} duplicate, ${overLimit} over limit).`
    : "";
}

export const replySchemaUnavailable =
  "This Graphed platform does not support reply schemas yet, so search term classification cannot run. Ask for the platform update, then retry.";
