import type { WarehouseValue } from "@graphed/cloud-sdk";
import { z } from "zod";

export function structuralSchema(schema: z.ZodType) {
  const result = z.toJSONSchema(schema, {
    target: "draft-07",
    io: "input",
    override: ({ jsonSchema }) => {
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
        jsonSchema.additionalProperties = false;
        jsonSchema.required = Object.keys(jsonSchema.properties ?? {});
      }
    },
  });
  return z.record(z.string(), z.json()).parse(result);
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
  "This Graphed platform does not support reply schemas yet, so SEO setup drafting cannot run. Ask for the platform update, then retry.";
