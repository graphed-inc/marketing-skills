import {
  aiOutputSchema,
  aiOutputValues,
  replySchemaUnavailable,
} from "./model-contract.js";
import type {
  LlmOutput,
  LlmRequest,
  PublicFetchResult,
} from "@graphed/cloud-sdk";
import { runFormula, truthy } from "./formula.js";
import { readColumn, type PresetConfig } from "./config.js";
import {
  aiOutputTokens,
  AI_PROMPT_CHARS,
  AI_RESEARCH_CHARS,
  aiSystemPrompt,
  presetTool,
  SEARCH_TOOL,
  VERIFY_TOOL,
} from "./estimate.js";
import { byId, bodyForPreset } from "./presets.js";
import {
  objectValue,
  type Column,
  type Json,
  type JsonObject,
} from "./model-shared.js";
import {
  display,
  getPath,
  isEmpty,
  parseJson,
  render,
  renderDeep,
  tokens,
  type RowContext,
} from "./template-shared.js";

export type CellIO = {
  call: (key: string, tool: string, input: JsonObject) => Promise<Json>;
  llm: (
    key: string,
    request: LlmRequest,
    validate?: (json: Json | undefined) => JsonObject,
  ) => Promise<LlmOutput>;
  publicFetch: (url: string) => Promise<PublicFetchResult>;
};

export class DailyLimitError extends Error {
  constructor() {
    super("Daily credit limit reached.");
  }
}

function pickValue(result: Json, paths: string[]) {
  if (!paths.length) return result;
  return paths
    .map((path) => getPath(result, path))
    .find((value) => !isEmpty(value));
}

async function runPreset(
  config: PresetConfig,
  ctx: RowContext,
  io: CellIO,
  key: string,
) {
  const tool = presetTool(config);
  const preset = Object.hasOwn(byId, config.preset)
    ? byId[config.preset]
    : undefined;
  if (!preset) throw new Error("Preset not found.");
  const missing: string[] = [];
  let body: JsonObject;
  if (preset.id === "custom") {
    const template = objectValue(parseJson(config.body));
    if (!template)
      throw new Error("The custom tool body must be a JSON object.");
    body = objectValue(renderDeep(template, ctx, missing)) ?? {};
    if (missing.length && config.skipIfMissing)
      return { skipped: `Missing ${missing.join(", ")}` };
  } else {
    const input: Record<string, string> = Object.create(null);
    for (const field of preset.inputs) {
      const value = render(config.inputs[field.key] ?? "", ctx).trim();
      if (value) input[field.key] = value;
      else if (field.required) missing.push(field.label);
    }
    if (missing.length) return { skipped: `Missing ${missing.join(", ")}` };
    if (!Object.keys(input).length) return { skipped: "No inputs" };
    body = bodyForPreset(preset.id, input);
  }
  if (preset.local) return { result: body, picked: body.value };

  try {
    const result = await io.call(key, tool, body);
    return {
      result,
      picked: pickValue(result, config.pick ? [config.pick] : preset.pick),
    };
  } catch (error) {
    if (
      error instanceof Error &&
      /^(?:404\b|not found$|no match\b)|\b(?:HTTP|status(?: code)?)\s+404\b/i.test(
        error.message,
      )
    )
      return { result: { noMatch: true }, picked: undefined };
    throw error;
  }
}

const rank = (value: string | null) =>
  value === "ok" ? 3 : value === "catch_all" ? 2 : value === null ? 3 : 1;

async function runWaterfall(
  steps: PresetConfig[],
  verifyEmail: boolean,
  ctx: RowContext,
  io: CellIO,
) {
  const tried: Json[] = [];
  const verification = new Map<string, { verdict: string; result: Json }>();
  let best:
    | { value: string; source: string; verify: string | null; result: Json }
    | undefined;
  for (const [index, step] of steps.entries()) {
    const attempt = await runPreset(step, ctx, io, `provider:${index}`);
    if (attempt.skipped) {
      tried.push({ step: step.preset, skipped: attempt.skipped });
      continue;
    }
    const value = display(attempt.picked).trim();
    const result = attempt.result ?? null;
    if (!value) {
      tried.push({ step: step.preset, value: null, result });
      continue;
    }
    let check = verification.get(value);
    if (verifyEmail && value.includes("@") && !check) {
      let response: Json;
      try {
        response = await io.call(`verify:${index}`, VERIFY_TOOL, {
          email: value,
        });
      } catch (error) {
        if (error instanceof DailyLimitError) throw error;
        response = {
          error: error instanceof Error ? error.message : "Verification failed",
        };
      }
      check = {
        verdict: display(getPath(response, "result")) || "unknown",
        result: response,
      };
      verification.set(value, check);
    }
    const verify = check?.verdict ?? null;
    tried.push({
      step: step.preset,
      value,
      verify,
      result,
      verification: check?.result ?? null,
    });
    if (verify === "invalid" || verify === "disposable") continue;
    if (!best || rank(verify) > rank(best.verify))
      best = { value, source: step.preset, verify, result };
    if (verify === null || verify === "ok") break;
  }
  return {
    picked: best?.value,
    result: {
      value: best?.value ?? null,
      source: best?.source ?? null,
      verify: best?.verify ?? null,
      tried,
      result: best?.result ?? null,
    },
  };
}

export async function runCell(
  column: Column,
  ctx: RowContext,
  io: CellIO,
): Promise<{ picked?: Json; result: Json }> {
  const config = readColumn(column);
  if (config.runIf && !truthy(runFormula(config.runIf, ctx)))
    return { result: null };
  switch (config.kind) {
    case "formula": {
      const value = config.field
        ? getPath(ctx.get(config.field.columnId)?.value, config.field.path)
        : runFormula(config.expr, ctx);
      const result =
        typeof value === "number" && !Number.isFinite(value)
          ? null
          : (value ?? null);
      return { picked: result, result };
    }
    case "enrich": {
      const attempt = await runPreset(config, ctx, io, "provider");
      return {
        picked: attempt.picked,
        result:
          attempt.result ??
          (attempt.skipped ? { skipped: attempt.skipped } : null),
      };
    }
    case "waterfall":
      return runWaterfall(config.steps, config.verify, ctx, io);
    case "http": {
      const missing: string[] = [];
      const url = render(config.url, ctx, missing);
      if (!url || missing.length) return { result: null };
      if (!/^https?:\/\//i.test(url))
        throw new Error("Enter a public HTTP or HTTPS URL.");
      const response = await io.publicFetch(url);
      if (response.status < 200 || response.status >= 300)
        throw new Error(`HTTP ${response.status}`);
      const json = parseJson(response.body);
      const result = json === undefined ? { body: response.body } : json;
      return {
        picked: config.pick
          ? getPath(result, config.pick)
          : typeof result === "object"
            ? result
            : response.body,
        result,
      };
    }
    case "ai": {
      const missing: string[] = [];
      const prompt = render(config.prompt, ctx, missing).slice(
        0,
        AI_PROMPT_CHARS,
      );
      if (
        !prompt.trim() ||
        (missing.length > 0 && missing.length === tokens(config.prompt).length)
      )
        return { result: null };
      const research = config.web
        ? await io.call("research", SEARCH_TOOL, {
            q: prompt.slice(0, 300),
            num: 8,
          })
        : null;
      const schema = config.fields.length
        ? aiOutputSchema(config.fields)
        : undefined;
      const valuesSchema = schema ? aiOutputValues(config.fields) : undefined;
      const validate =
        valuesSchema &&
        ((json: Json | undefined) => {
          if (json === undefined) throw new Error(replySchemaUnavailable);
          return valuesSchema.parse(json);
        });
      const reply = await io.llm(
        "model",
        {
          model: config.model,
          maxTokens: aiOutputTokens(config.fields),
          ...(schema ? { schema } : {}),
          messages: [
            {
              role: "system",
              content: aiSystemPrompt(config.fields),
            },
            {
              role: "user",
              content:
                prompt +
                (research
                  ? `\n\nWeb research:\n${JSON.stringify(research).slice(0, AI_RESEARCH_CHARS)}`
                  : ""),
            },
          ],
        },
        validate,
      );
      const values = validate?.(reply.json);
      const answer = values ? JSON.stringify(values) : reply.text.trim();
      return {
        picked: values ?? answer,
        result: {
          answer,
          ...(values ?? {}),
          ...(research ? { research } : {}),
        },
      };
    }
  }
}
