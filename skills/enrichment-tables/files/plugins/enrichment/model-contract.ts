import type { LlmJsonSchema } from "@graphed/cloud-sdk";
import { z } from "zod";
import type { Json } from "./model-shared.js";
import { parseJson } from "./template-shared.js";

// Strict providers require fixed object keys. Preserve arbitrary nested cell values
// in a tagged field while keeping primitive values native.
const cellValue = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
  z.strictObject({ json: z.string() }),
]);

export function aiReplyKeys(fields: string[]) {
  // Each key appears twice in the schema. Leave room for the surrounding schema.
  if (
    fields.includes("__proto__") ||
    Buffer.byteLength(JSON.stringify(fields)) > 6_000
  )
    return fields.map((field) => `field_${fields.indexOf(field) + 1}`);
  return fields;
}

export function aiOutputSchema(fields: string[]): LlmJsonSchema {
  const schema = z.strictObject(
    Object.fromEntries(aiReplyKeys(fields).map((key) => [key, cellValue])),
  );
  const contract = z.toJSONSchema(schema, {
    target: "draft-07",
  });
  delete contract.$schema;
  return z.record(z.string(), z.json()).parse(contract);
}

function decodeCellValue(value: Json | undefined): Json {
  const parsed = cellValue.safeParse(value);
  if (!parsed.success || parsed.data === null) return "";
  if (typeof parsed.data !== "object") return parsed.data;
  const nested = parseJson(parsed.data.json);
  return nested && typeof nested === "object" ? nested : "";
}

export function aiOutputValues(fields: string[]) {
  const keys = aiReplyKeys(fields);
  return z
    .record(z.string(), z.json())
    .refine(
      (value) => keys.some((key) => Object.hasOwn(value, key)),
      `Return an object with the keys ${fields.join(", ")}`,
    )
    .transform((value) =>
      Object.fromEntries(
        fields.map((field, index) => {
          const key = keys[index] ?? field;
          return [
            field,
            decodeCellValue(Object.hasOwn(value, key) ? value[key] : undefined),
          ];
        }),
      ),
    );
}

export const replySchemaUnavailable =
  "This Graphed platform does not support reply schemas yet, so structured AI enrichment cannot run. Ask for the platform update, then retry.";
