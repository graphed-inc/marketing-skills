import type { LlmJsonSchema, WarehouseValue } from "@graphed/cloud-sdk";
import { expect, it } from "vitest";
import { z } from "zod";
import { briefRequest } from "../brief.js";
import { draftPlan } from "../draft.js";
import { settings } from "../inputs.js";
import { normalizeModelReply } from "../model-contract.js";
import { voiceRequest } from "../workflows/generate-steps.js";
import { briefResponse } from "./fixtures.js";

function checkStructuralSchema(value: WarehouseValue): void {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("Expected a schema object");
  for (const keyword of Object.keys(value))
    expect([
      "type",
      "properties",
      "required",
      "additionalProperties",
      "items",
      "anyOf",
      "enum",
      "const",
    ]).toContain(keyword);
  if (value.type === "object") {
    expect(value.additionalProperties).toBe(false);
    const properties = value.properties;
    if (
      !properties ||
      typeof properties !== "object" ||
      Array.isArray(properties)
    )
      throw new Error("Expected object properties");
    expect(value.required).toEqual(
      expect.arrayContaining(Object.keys(properties)),
    );
    expect(value.required).toHaveLength(Object.keys(properties).length);
    Object.values(properties).forEach(checkStructuralSchema);
  }
  if (value.items !== undefined) checkStructuralSchema(value.items);
  if (Array.isArray(value.anyOf)) value.anyOf.forEach(checkStructuralSchema);
}

function checkRequestSchema(schema: LlmJsonSchema | undefined) {
  expect(schema).toBeDefined();
  if (!schema) throw new Error("Missing request schema");
  expect(Buffer.byteLength(JSON.stringify(schema))).toBeLessThan(16 * 1024);
  checkStructuralSchema(schema);
}

it("sends structural schemas for brief, voice, intro, and ending while sections use Markdown", () => {
  const profile = settings.parse({}).voice;
  const input = { keyword: "plumber crm", language: "en", profile };
  const { request } = briefRequest({
    ...input,
    serp: { organic: [], questions: [] },
    pages: [],
  });
  checkRequestSchema(request.schema);
  expect(request.schema?.properties).toMatchObject({
    facts: { anyOf: [{ type: "array" }, { type: "null" }] },
  });
  checkRequestSchema(
    voiceRequest("Homepage text", "example.test", "en").schema,
  );
  for (const { part, request } of draftPlan({
    ...input,
    brief: briefResponse,
  })) {
    if (part === "sections") expect(request.schema).toBeUndefined();
    else checkRequestSchema(request.schema);
  }
});

it("removes placeholders inside union branches and preserves required nulls", () => {
  const schema = z.object({
    items: z.array(
      z.union([
        z.strictObject({
          kind: z.literal("optional"),
          note: z.string().optional(),
        }),
        z.strictObject({
          kind: z.literal("nullable"),
          note: z.string().nullable(),
        }),
      ]),
    ),
  });
  const json = {
    items: [
      { kind: "optional", note: null },
      { kind: "nullable", note: null },
      { kind: "optional", note: "Keep this" },
    ],
  };

  expect(schema.parse(normalizeModelReply(json, schema))).toEqual({
    items: [
      { kind: "optional" },
      { kind: "nullable", note: null },
      { kind: "optional", note: "Keep this" },
    ],
  });
  expect(json.items[0]).toEqual({ kind: "optional", note: null });
});
