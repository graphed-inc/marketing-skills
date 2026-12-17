import { z } from "zod";
import { engineConfigs } from "../../engines-shared.js";
import type { Engine, PromptInput } from "../../inputs.js";

export const engineNames: Record<Engine, string> = {
  chatgpt: engineConfigs.chatgpt.name,
  aio: engineConfigs.aio.name,
  aimode: engineConfigs.aimode.name,
  gemini: engineConfigs.gemini.name,
  copilot: engineConfigs.copilot.name,
  "meta-ai": engineConfigs["meta-ai"].name,
  perplexity: engineConfigs.perplexity.name,
  claude: engineConfigs.claude.name,
};

export const lines = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

export function readList<T>(schema: z.ZodType<T>, json: string) {
  try {
    return z.array(schema).parse(JSON.parse(json));
  } catch {
    throw new Error(
      "A saved list is invalid. Reload setup or replace the list.",
    );
  }
}

export function mergePrompts(
  existing: PromptInput[],
  suggestions: PromptInput[],
) {
  const result = new Map<string, PromptInput>();
  for (const item of [...existing, ...suggestions]) {
    const key = item.text.trim().toLowerCase().replace(/\s+/g, " ");
    if (!result.has(key)) result.set(key, item);
  }
  return [...result.values()].slice(0, 300);
}

export function promptLines(previous: PromptInput[], text: string) {
  const byText = new Map(previous.map((item) => [item.text, item]));
  return lines(text).map(
    (line): PromptInput =>
      byText.get(line) ?? {
        text: line,
        topic: "",
        funnel: "middle",
        source: "manual",
        volume: null,
        active: true,
      },
  );
}

export function highlightBrands(text: string, own: string[], rivals: string[]) {
  const names = [...own, ...rivals]
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  if (!names.length) return [{ text, tone: "" }];
  const alternatives = names.map((name) =>
    name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
  );
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}])(${alternatives.join("|")})(?![\\p{L}\\p{N}])`,
    "giu",
  );
  const brand = new Set(own.map((name) => name.toLowerCase()));
  return text.split(pattern).map((part, index) => ({
    text: part,
    tone:
      index % 2 === 0 ? "" : brand.has(part.toLowerCase()) ? "brand" : "rival",
  }));
}

export function webUrl(value: string) {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) ? url.href : undefined;
  } catch {
    return undefined;
  }
}

export { formatCreditEstimate as formatEstimate } from "../../ai-cost.js";
