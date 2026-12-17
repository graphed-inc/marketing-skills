import type { LlmJsonSchema, WarehouseValue } from "@graphed/cloud-sdk";
import { expect } from "vitest";

export function expectStructuralSchema(schema: LlmJsonSchema | undefined) {
  expect(schema).toBeDefined();
  if (!schema) return;
  expect(Buffer.byteLength(JSON.stringify(schema), "utf8")).toBeLessThan(
    16 * 1024,
  );

  function check(value: WarehouseValue) {
    if (Array.isArray(value)) {
      value.forEach(check);
      return;
    }
    if (!value || typeof value !== "object") return;
    expect(
      typeof value.type === "string" ||
        Array.isArray(value.anyOf) ||
        typeof value.$ref === "string",
    ).toBe(true);
    if (value.type === "object") {
      expect(value.additionalProperties).toBe(false);
      const properties = Object.keys(value.properties ?? {});
      expect(value.required).toEqual(expect.arrayContaining(properties));
      expect(value.required).toHaveLength(properties.length);
    }
    for (const key of [
      "maxItems",
      "minItems",
      "uniqueItems",
      "minimum",
      "maximum",
      "minLength",
      "maxLength",
      "pattern",
    ]) {
      expect(value).not.toHaveProperty(key);
    }
    for (const key of ["properties", "definitions", "$defs"]) {
      const entries = value[key];
      if (entries && typeof entries === "object")
        Object.values(entries).forEach(check);
    }
    for (const key of ["items", "anyOf", "oneOf", "allOf"]) {
      const child = value[key];
      if (child !== undefined) check(child);
    }
  }
  check(schema);
}
