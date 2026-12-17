import type { WarehouseValue } from "@graphed/cloud-sdk";
import { z } from "zod";

export function structuralSchema(schema: z.ZodType) {
  return z.record(z.string(), z.json()).parse(inputSchema(schema, true));
}

function inputSchema(schema: z.ZodType, strict = false) {
  return z.toJSONSchema(schema, {
    target: "draft-07",
    io: "input",
    ...(strict && { override: makeStructural }),
  });
}

function makeStructural({
  jsonSchema,
}: {
  jsonSchema: z.core.JSONSchema.JSONSchema;
}) {
  for (const keyword of [
    "default",
    "minimum",
    "maximum",
    "exclusiveMinimum",
    "exclusiveMaximum",
    "minLength",
    "maxLength",
    "pattern",
    "format",
    "minItems",
    "maxItems",
    "uniqueItems",
  ])
    delete jsonSchema[keyword];
  if (jsonSchema.type === "object") {
    const properties = jsonSchema.properties ?? {};
    for (const [key, property] of Object.entries(properties)) {
      if (typeof property !== "boolean" && !jsonSchema.required?.includes(key))
        properties[key] = { anyOf: [property, { type: "null" }] };
    }
    jsonSchema.additionalProperties = false;
    jsonSchema.required = Object.keys(properties);
  }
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
  return { value: schema.parse(filter(raw, schema, "")), warnings };
}

export const replySchemaUnavailable =
  "This Graphed platform does not support reply schemas yet, so AI Search model analysis cannot run. Ask for the platform update, then retry.";
