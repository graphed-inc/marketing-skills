import type { LlmJsonSchema, WarehouseValue } from "@graphed/cloud-sdk";
import { expect } from "vitest";
import { z } from "zod";

export function checkStructuralSchema(schema: LlmJsonSchema | undefined) {
  expect(schema).toBeDefined();
  if (!schema) throw new Error("Missing reply schema");
  expect(Buffer.byteLength(JSON.stringify(schema))).toBeLessThan(16 * 1024);
  checkNode(schema);
  return schema;
}

function checkNode(value: WarehouseValue) {
  const node = z.record(z.string(), z.json()).parse(value);
  if (node.type === "object") {
    const properties = z.record(z.string(), z.json()).parse(node.properties);
    expect(node.additionalProperties).toBe(false);
    expect(node.required).toEqual(Object.keys(properties));
    Object.values(properties).forEach(checkNode);
  }
  for (const key of [
    "minimum",
    "maximum",
    "minLength",
    "maxLength",
    "minItems",
    "maxItems",
    "uniqueItems",
  ])
    expect(node).not.toHaveProperty(key);
  if (node.items !== undefined) {
    for (const child of Array.isArray(node.items) ? node.items : [node.items])
      checkNode(child);
  }
  if (Array.isArray(node.anyOf)) node.anyOf.forEach(checkNode);
}
