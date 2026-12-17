import { expect } from "vitest";
import type { LlmJsonSchema, WarehouseValue } from "@graphed/cloud-sdk";

export function expectStructuralSchema(schema: LlmJsonSchema | undefined) {
  expect(schema).toBeDefined();
  expect(Buffer.byteLength(JSON.stringify(schema ?? {}))).toBeLessThan(
    16 * 1024,
  );
  function check(node: WarehouseValue) {
    if (Array.isArray(node)) {
      node.forEach(check);
    } else if (node && typeof node === "object") {
      if (
        node.type === "object" ||
        (Array.isArray(node.type) && node.type.includes("object")) ||
        node.properties !== undefined
      ) {
        expect(node.additionalProperties).toBe(false);
        expect(
          Array.isArray(node.required)
            ? [...node.required].sort()
            : node.required,
        ).toEqual(Object.keys(node.properties ?? {}).sort());
      }
      for (const key of [
        "minItems",
        "maxItems",
        "uniqueItems",
        "minimum",
        "maximum",
        "exclusiveMinimum",
        "exclusiveMaximum",
        "minLength",
        "maxLength",
        "pattern",
        "format",
        "default",
      ])
        expect(node).not.toHaveProperty(key);
      Object.values(node).forEach(check);
    }
  }
  check(schema ?? {});
}
