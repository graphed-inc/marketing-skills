import type { LlmRequest, TextLlm, WarehouseValue } from "@graphed/cloud-sdk";
import { z } from "zod";

function inputSchema(schema: z.ZodType) {
  return z.toJSONSchema(schema, { target: "draft-07", io: "input" });
}

// Keep provider validation structural. Zod still checks editorial constraints locally.
export function structuralSchema(schema: z.ZodType) {
  const generated = inputSchema(schema);

  function shape(node: boolean | z.core.JSONSchema.JSONSchema): WarehouseValue {
    if (typeof node === "boolean") return node;
    if (node.properties) {
      const properties = Object.fromEntries(
        Object.entries(node.properties).map(([key, property]) => [
          key,
          node.required?.includes(key)
            ? shape(property)
            : { anyOf: [shape(property), { type: "null" }] },
        ]),
      );
      return {
        type: "object",
        properties,
        required: Object.keys(properties),
        additionalProperties: false,
      };
    }
    if (node.type === "array" && node.items && !Array.isArray(node.items))
      return { type: "array", items: shape(node.items) };
    if (node.anyOf) return { anyOf: node.anyOf.map(shape) };
    if (node.oneOf) return { anyOf: node.oneOf.map(shape) };
    if (node.enum) return { enum: node.enum };
    if (node.const !== undefined) return { enum: [node.const] };
    if (
      typeof node.type === "string" &&
      node.type !== "object" &&
      node.type !== "array"
    )
      return { type: node.type };
    throw new Error("Unsupported structured reply schema");
  }

  return z.record(z.string(), z.json()).parse(shape(generated));
}

// Use the original required list. The wire schema requires every property and
// therefore cannot distinguish a null placeholder from a required nullable key.
export function normalizeModelReply(
  value: WarehouseValue,
  schema: z.ZodType,
): WarehouseValue {
  return removeOptionalNulls(value, inputSchema(schema));
}

function removeOptionalNulls(
  value: WarehouseValue,
  node: boolean | z.core.JSONSchema.JSONSchema,
): WarehouseValue {
  if (typeof node === "boolean" || value === null) return value;
  const branches = node.anyOf ?? node.oneOf;
  if (branches) {
    // Prefer a branch that already accepts the value, including required nulls.
    const candidates = branches.map((branch) => ({
      branch,
      schema: z.fromJSONSchema(branch),
    }));
    const matching = candidates.find(({ schema }) =>
      schema.safeParse(value).success,
    );
    if (matching) return removeOptionalNulls(value, matching.branch);
    for (const candidate of candidates) {
      const normalized = removeOptionalNulls(value, candidate.branch);
      if (candidate.schema.safeParse(normalized).success) return normalized;
    }
    return value;
  }
  if (Array.isArray(value)) {
    const { items } = node;
    return items !== undefined && !Array.isArray(items)
      ? value.map((item) => removeOptionalNulls(item, items))
      : value;
  }
  const properties = node.properties;
  if (properties && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).flatMap(([key, item]) => {
        if (!Object.hasOwn(properties, key)) return [[key, item]];
        if (item === null && !node.required?.includes(key)) return [];
        return [[key, removeOptionalNulls(item, properties[key] ?? true)]];
      }),
    );
  return value;
}

export function validationFeedback(error: Error) {
  return error instanceof z.ZodError
    ? JSON.stringify(error.issues)
    : error.message;
}

export const semanticRepairPrefix =
  "Regenerate the complete reply using the original evidence. Correct these issues:\n";
export const semanticRepairIssueLimit = 1500;

type MessageContent = LlmRequest["messages"][number]["content"];
type ModelRequest<Content extends MessageContent> = Omit<
  LlmRequest,
  "messages"
> & {
  messages: {
    role: LlmRequest["messages"][number]["role"];
    content: Content;
  }[];
};

function repairRequest<Content extends MessageContent>(
  input: ModelRequest<Content>,
  issues: string,
  instruction: (issues: string) => string,
) {
  return {
    ...input,
    ...(input.idempotencyKey
      ? { idempotencyKey: input.idempotencyKey + ":repair" }
      : {}),
    messages: [
      ...input.messages,
      { role: "user" as const, content: instruction(issues) },
    ],
  };
}

export function semanticRepairInstruction(issues: string) {
  return semanticRepairPrefix + issues.slice(0, semanticRepairIssueLimit);
}

export type RecoveredModelReply = { value: WarehouseValue; warnings: string[] };

type ModelReply<Result> = {
  result: Result;
  value?: WarehouseValue;
  warning?: string;
  terminal?: boolean;
  settle?: (
    error: Error | null,
    recovered?: RecoveredModelReply,
  ) => Promise<void>;
};

type ReplyOptions = {
  repairInstruction?: (issues: string) => string;
  mergeRepair?: boolean;
};

export async function requestModelReply<Content extends MessageContent, Result>(
  request: ModelRequest<Content>,
  send: (
    input: ModelRequest<Content | string>,
    repair: boolean,
  ) => Promise<ModelReply<Result>>,
  validate: (value: WarehouseValue) => void,
  /** Recovers usable content when a semantic repair is incomplete or unavailable. */
  salvage?: (values: WarehouseValue[]) => RecoveredModelReply | null,
  options: ReplyOptions = {},
) {
  let input: ModelRequest<Content | string> = request;
  const values: WarehouseValue[] = [];
  let first: { result: Result } | undefined;
  function recoverWithoutRepair(warning?: string) {
    const recovered = first ? salvage?.(values) : null;
    if (recovered && first)
      return {
        status: "salvaged" as const,
        ...recovered,
        repairWarning: warning,
        result: first.result,
        repairUnavailable: true,
      };
    return null;
  }

  for (const repair of options.repairInstruction ? [false, true] : [false]) {
    let reply: ModelReply<Result>;
    try {
      reply = await send(input, repair);
    } catch (error) {
      if (error instanceof ReplySchemaUnavailableError) throw error;
      const recovered = recoverWithoutRepair();
      if (recovered) return recovered;
      throw error;
    }
    if (reply.value === undefined) {
      const recovered = reply.terminal ? null : recoverWithoutRepair(reply.warning);
      return recovered ?? { status: "stopped" as const, result: reply.result };
    }
    if (!repair) first = reply;
    values.push(reply.value);

    let invalid: Error | undefined;
    try {
      validate(reply.value);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      invalid = error;
    }
    if (repair && (invalid || options.mergeRepair)) {
      const recovered = salvage?.(values);
      if (recovered) {
        await reply.settle?.(null, recovered);
        return {
          status: "salvaged" as const,
          ...recovered,
          result: reply.result,
        };
      }
    }
    if (invalid) {
      const error = invalid;
      await reply.settle?.(error);
      if (repair || !options.repairInstruction)
        return { status: "invalid" as const, error, result: reply.result };
      input = repairRequest(
        request,
        validationFeedback(error),
        options.repairInstruction,
      );
      continue;
    }
    await reply.settle?.(null);
    return {
      status: "ok" as const,
      warnings: [],
      value: reply.value,
      result: reply.result,
    };
  }
  throw new Error("Missing model response");
}

export async function generateModelReply(
  request: Parameters<TextLlm>[0],
  llm: TextLlm,
  validate: (value: WarehouseValue) => void,
  salvage?: (values: WarehouseValue[]) => RecoveredModelReply | null,
  options: ReplyOptions = {},
) {
  const response = await requestModelReply(
    request,
    async (input) => {
      const result = await llm(input);
      if (input.schema && result.json === undefined)
        throw new ReplySchemaUnavailableError();
      return { result, value: input.schema ? result.json : result.text };
    },
    validate,
    salvage,
    options,
  );
  if (response.status === "ok" || response.status === "salvaged")
    return response;
  if (response.status === "invalid") throw response.error;
  throw new Error("Missing model response");
}

export function keepValid<T>(
  items: WarehouseValue[],
  read: (item: WarehouseValue) => T | undefined,
  {
    key = JSON.stringify,
    max = Infinity,
  }: {
    key?: (item: T) => string | string[];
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
    const ids = [key(parsed)].flat();
    if (ids.some((id) => seen.has(id))) duplicate++;
    else if (value.length >= max) overLimit++;
    else {
      for (const id of ids) seen.add(id);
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

type ListRule = {
  max?: number;
  key?: (item: WarehouseValue) => string | string[];
  accepts?: (item: WarehouseValue) => boolean;
};

export function recoverModelItems<Schema extends z.ZodType>(
  raw: WarehouseValue,
  schema: Schema,
  rules: Partial<Record<string, ListRule>>,
) {
  const warnings: string[] = [];
  function filter(
    value: WarehouseValue,
    current: z.core.$ZodType,
    path: string,
  ): WarehouseValue {
    if (current instanceof z.ZodDefault || current instanceof z.ZodOptional)
      return filter(value, current.unwrap(), path);
    if (current instanceof z.ZodArray) {
      const rule = rules[path];
      if (!Array.isArray(value)) {
        warnings.push(`Dropped 1 invalid ${path || "list"}.`);
        return [];
      }
      const itemSchema = current.element;
      const kept = keepValid(
        value,
        (item) => {
          const parsed = z.safeParse(
            itemSchema,
            filter(item, itemSchema, `${path}[]`),
          );
          if (!parsed.success) return undefined;
          const normalized = z.json().parse(parsed.data);
          return rule?.accepts && !rule.accepts(normalized)
            ? undefined
            : normalized;
        },
        rule,
      );
      const warning = droppedItems(path || "items", kept);
      if (warning) warnings.push(warning);
      return kept.value;
    }
    if (
      current instanceof z.ZodObject &&
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value)
    ) {
      const shape: Record<string, z.core.$ZodType> = current.shape;
      return Object.fromEntries(
        Object.entries(shape).flatMap(([key, field]) => {
          const item = value[key];
          if (item === undefined && !(field instanceof z.ZodArray)) return [];
          return [
            [
              key,
              filter(
                item === undefined ? [] : item,
                field,
                path ? `${path}.${key}` : key,
              ),
            ],
          ];
        }),
      );
    }
    return value;
  }
  const value = schema.parse(filter(raw, schema, ""));
  return { value, warnings };
}

export const replySchemaUnavailable =
  "This Graphed platform does not support reply schemas yet, so SEO writing cannot run. Ask for the platform update, then retry.";

export class ReplySchemaUnavailableError extends Error {
  constructor() {
    super(replySchemaUnavailable);
  }
}
