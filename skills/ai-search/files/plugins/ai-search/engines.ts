import type {
  AppTools,
  TextLlm,
  WarehouseRow,
  WarehouseValue,
} from "@graphed/cloud-sdk";
import { countries, type Engine, type Project } from "./inputs.js";
import { cleanDomain } from "./market.js";
import { record, string } from "./tool-results.js";

import type { engineConfigs } from "./engines-shared.js";

export { availableEngines, engineConfigs } from "./engines-shared.js";

export function cloroInput(
  engine: Engine,
  prompt: string,
  market: Pick<Project, "location">,
): WarehouseRow {
  return {
    prompt,
    country: countries[market.location],
    ...(engine === "aio"
      ? {
          pages: 1,
          include: {
            html: false,
            paaAioverview: false,
            aioverview: { markdown: true },
          },
        }
      : { include: { markdown: true } }),
  };
}

export function engineLlmInput(
  config: typeof engineConfigs.perplexity | typeof engineConfigs.claude,
  prompt: string,
  market: Pick<Project, "location" | "language">,
): Parameters<AppTools["llm"]>[0] {
  return {
    model: config.model,
    maxTokens: config.maxTokens,
    messages: [
      {
        role: "user",
        content: `${prompt}\n\n(I am in ${countries[market.location]}. Answer in language code ${market.language}.)`,
      },
    ],
  };
}

export type Citation = {
  url: string;
  domain: string;
  title: string;
  position: number;
};

export function cleanUrl(value: string) {
  try {
    const url = new URL(value);
    const host = cleanDomain(url.hostname);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      !host ||
      url.username ||
      url.password ||
      (/^google\.(?:com|[a-z]{2}|(?:com|co)\.[a-z]{2})$/.test(host) &&
        /^\/(?:goto|search|url)(?:\/|$)/.test(url.pathname))
    )
      return null;
    url.hostname = host;
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) {
      if (/^(?:utm_|srsltid$)/i.test(key)) url.searchParams.delete(key);
    }
    return url.toString();
  } catch {
    return null;
  }
}

export function sourcesOf(values: WarehouseValue[]) {
  const sources = new Map<string, Citation>();
  for (const value of values) {
    const row = record(value);
    const url = cleanUrl(
      string(value) ?? string(row.url) ?? string(row.link) ?? "",
    );
    if (!url) continue;
    const title = (string(row.label) ?? string(row.title) ?? "").slice(0, 200);
    const previous = sources.get(url);
    if (previous) {
      if (!previous.title) previous.title = title;
      continue;
    }
    sources.set(url, {
      url,
      domain: new URL(url).hostname,
      title,
      position: sources.size + 1,
    });
  }
  return [...sources.values()].slice(0, 200);
}

export function noAnswer(error: string) {
  return {
    ok: false,
    text: "",
    sources: [],
    model: "",
    error: error.slice(0, 300),
  } satisfies NormalizedAnswer;
}
export type NormalizedAnswer = {
  ok: boolean;
  text: string;
  sources: Citation[];
  model: string;
  error: string | null;
};

function list(value: WarehouseValue | undefined) {
  return Array.isArray(value) ? value : [];
}

export function normalize(
  engine: Engine,
  output: WarehouseValue,
): NormalizedAnswer {
  const envelope = record(output);
  const response = record(envelope.response);
  const result = engine === "aio" ? record(response.aioverview) : response;
  const text = string(result.markdown)?.trim() || string(result.text)?.trim();
  if (!text)
    return noAnswer(
      engine === "aio"
        ? "No AI Overview for this query"
        : (string(record(envelope.task).status) ?? "Empty answer"),
    );
  return {
    ok: true,
    text: text.slice(0, 100_000),
    model: (
      string(result.model) ??
      string(result.modelName) ??
      string(record(envelope.task).model) ??
      ""
    ).slice(0, 80),
    sources: sourcesOf([
      ...list(result.citationPills),
      ...list(result.sources),
      ...list(result.citations),
    ]),
    error: null,
  };
}

export function normalizeLlm(
  response: Awaited<ReturnType<TextLlm>>,
): NormalizedAnswer {
  const text = response.text.trim();
  if (!text) return noAnswer("Empty answer");
  const urls = [...text.matchAll(/https?:\/\/[^\s)\]"'<>]+/g)].map(([url]) =>
    url.replace(/[.,;!?]+$/, ""),
  );
  return {
    ok: true,
    text,
    sources: sourcesOf(urls),
    model: response.model,
    error: null,
  };
}
