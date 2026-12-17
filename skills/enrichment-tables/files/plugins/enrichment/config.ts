import { z } from "zod";
import { stringMap, type Column } from "./model-shared.js";

const condition = { runIf: z.string().max(20_000).optional() };
const preset = z.object({
  preset: z.string().min(1),
  inputs: stringMap.default({}),
  tool: z.string().trim().optional(),
  body: z.string().max(40_000).default("{}"),
  pick: z.string().optional(),
  skipIfMissing: z.boolean().default(true),
});
export type PresetConfig = z.output<typeof preset>;
const formula = z.object({
  ...condition,
  expr: z.string().max(20_000).default(""),
  field: z
    .object({ columnId: z.string(), path: z.string().max(4_000) })
    .optional(),
});
const enrich = preset.extend(condition);
const waterfall = z.object({
  ...condition,
  steps: preset.array().min(1).max(12),
  verify: z.boolean().default(false),
});
const ai = z.object({
  ...condition,
  prompt: z.string().trim().min(1).max(20_000),
  model: z
    .enum([
      "openai/gpt-4o-mini",
      "openai/gpt-4o",
      "google/gemini-2.5-flash-lite",
      "anthropic/claude-haiku-4.5",
      "anthropic/claude-haiku-4.5:online",
      "perplexity/sonar",
      "anthropic/claude-sonnet-4.5",
    ])
    .default("openai/gpt-4o-mini"),
  web: z.boolean().default(false),
  fields: z.string().trim().min(1).max(100).array().max(20).default([]),
});
const http = z.object({
  ...condition,
  url: z.string().trim().min(1).max(4_000),
  pick: z.string().optional(),
});

export function readColumn(column: Pick<Column, "kind" | "config">) {
  switch (column.kind) {
    case "formula":
      return { kind: column.kind, ...formula.parse(column.config) };
    case "enrich":
      return { kind: column.kind, ...enrich.parse(column.config) };
    case "waterfall":
      return { kind: column.kind, ...waterfall.parse(column.config) };
    case "ai":
      return { kind: column.kind, ...ai.parse(column.config) };
    case "http":
      return { kind: column.kind, ...http.parse(column.config) };
  }
}
