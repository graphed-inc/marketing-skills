import type { TextLlm, WarehouseValue } from "@graphed/cloud-sdk";
import {
  recoverModelItems,
  replySchemaUnavailable,
  normalizeModelReply,
  structuralSchema,
} from "./model-contract.js";
import { oversizedToolResult } from "./tool-error.js";
import { z } from "zod";
import type { Project } from "./inputs.js";
import { TOKENS_PER_ANSWER_READ } from "./budget.js";

export { ANSWER_READ_INPUT_CHARS, TOKENS_PER_ANSWER_READ } from "./budget.js";

type Brand = Pick<
  Project,
  "brand" | "domain" | "aliases" | "competitors" | "facts"
>;
type TrackedBrand = { key: string; name: string; forms: string[] };
const escape = (term: string) => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// "2 Cup Loam" also matches "2-Cup Loam", but only as capitalized, so a
// plain "2-cup loam scoop" is not the brand.
const hyphenated = (term: string) =>
  escape(term).replace(/\s+/g, "[\\s\\u002D\\u2010-\\u2014]+");
function variants(term: string) {
  return [
    wholeTerm(escape(term), "gi"),
    ...(/\s/.test(term) ? [wholeTerm(hyphenated(term), "g")] : []),
  ];
}
// Only a plain word can be an ordinary capitalized word at a sentence start.
const plainWord = (term: string) => /^\p{L}+$/u.test(term);
// "MossDen" spelled exactly is never an ordinary word, wherever it stands.
const innerCapital = (term: string) => /^.\p{L}*\p{Lu}/u.test(term);
const loose = (term: string) => /[.\s]/.test(term);
const sentenceStart = /(?:^\s*$|[\n.!?:]\s*|[-*•]\s+|\d+[.)]\s+|\*\*)$/;
const listOrHeading = /(?:[-*•]\s+|\d+[.)]\s+|\*\*|(?:^|\n)#{1,6}\s+)$/;
const namePredicate = /^\s+(?:is|was|has|offers|provides|supports|works)\b/i;
const boundary = "[^\\p{L}\\p{N}]";

function brandTerms(
  key: string,
  name: string,
  domain: string,
  aliases: string[] = [],
): TrackedBrand {
  const stem = domain.split(".")[0] ?? "";
  const nameWords = name.toLowerCase().split(/\s+/);
  const domainAlias =
    nameWords.length > 1 && nameWords.includes(stem) ? "" : stem;
  return {
    key,
    name,
    forms: [...new Set([name, domain, domainAlias, ...aliases])].filter(
      (term) => term.length > 2,
    ),
  };
}
function tracked(brand: Brand) {
  return [
    brandTerms("me", brand.brand, brand.domain, brand.aliases),
    ...brand.competitors.map(({ name, domain }) =>
      brandTerms(domain, name, domain),
    ),
  ];
}

function wholeTerm(pattern: string, flags: string) {
  return new RegExp(
    `(^|${boundary})(?:${pattern})(?=$|${boundary})`,
    `${flags}u`,
  );
}

// Keywords and prompts are often all lowercase, so case never matters here.
function hasTerm(text: string, terms: string[]) {
  return terms.some((term) => wholeTerm(hyphenated(term), "i").test(text));
}

function firstIndex(text: string, terms: string[]) {
  return terms.reduce((first, term) => {
    const isLoose = loose(term);
    const upper = term.charAt(0).toUpperCase();
    const res = isLoose
      ? variants(term)
      : [
          wholeTerm(
            [
              ...(innerCapital(term) ? [term] : []),
              upper + term.slice(1),
              upper + term.slice(1).toLowerCase(),
            ]
              .map(escape)
              .join("|"),
            "g",
          ),
        ];
    for (const re of res)
      for (const hit of text.matchAll(re)) {
        const at = hit.index + (hit[1]?.length ?? 0);
        const exactName = innerCapital(term) && text.startsWith(term, at);
        const before = text.slice(0, at);
        const namedAtStart =
          !innerCapital(term) &&
          (listOrHeading.test(before) ||
            namePredicate.test(text.slice(at + term.length)));
        if (
          !isLoose &&
          plainWord(term) &&
          !exactName &&
          !namedAtStart &&
          sentenceStart.test(before)
        )
          continue;
        first = Math.min(first, at);
        break;
      }
    return first;
  }, Infinity);
}

export function match(brand: Brand, text: string) {
  return tracked(brand)
    .map(({ key, name, forms }) => ({ key, name, at: firstIndex(text, forms) }))
    .filter(({ at }) => Number.isFinite(at))
    .sort((a, b) => a.at - b.at)
    .map(({ key, name }, index) => ({ key, name, position: index + 1 }));
}

export function isBranded(brand: Brand, text: string) {
  return hasTerm(
    text,
    brandTerms("me", brand.brand, brand.domain, brand.aliases).forms,
  );
}

export const sentiment = z.enum(["positive", "neutral", "negative"]);
const names = z.array(z.string().trim().min(1).max(120)).max(50);
const fact = z.object({
  claim: z.string().trim().min(1).max(300),
  truth: z.string().trim().min(1).max(300),
  severity: z.enum(["high", "medium", "low"]),
  excerpt: z.string().trim().min(1).max(500),
});
export type FactFlag = z.output<typeof fact>;
export const reading = z.object({
  sentiment: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(120),
        s: sentiment,
        why: z.string().max(200),
      }),
    )
    .default([]),
  ordinary: names.default([]),
  others: names.default([]),
  facts: z.array(fact).max(20).default([]),
  recommends: names.default([]),
});
const readingObject = z.record(z.string(), z.json()).refine((value) => {
  const keys = Object.keys(value);
  return keys.some((key) => Object.hasOwn(reading.shape, key));
}, "Expected answer-reading fields");

export function readAnswerModel(
  json: WarehouseValue | undefined,
  evidence: { facts: string[]; answer: string },
) {
  const raw = normalizeModelReply(readingObject.parse(json), reading);
  const key = (item: WarehouseValue) => String(item).toLowerCase();
  const result = recoverModelItems(raw, reading, {
    sentiment: {
      key: (item) =>
        reading.shape.sentiment.unwrap().element.parse(item).name.toLowerCase(),
    },
    ordinary: { key, max: 50 },
    others: { key, max: 15 },
    recommends: { key, max: 50 },
    facts: {
      max: 6,
      accepts: (item) => {
        const flag = fact.safeParse(item).data;
        return Boolean(
          flag &&
          evidence.facts.includes(flag.truth) &&
          evidence.answer.includes(flag.excerpt),
        );
      },
    },
  });
  const warning = result.warnings.join(" ");
  if (
    warning &&
    !result.value.sentiment.length &&
    !result.value.ordinary.length &&
    !result.value.others.length &&
    !result.value.recommends.length &&
    !result.value.facts.length
  )
    throw new Error("Expected answer-reading fields");
  return { value: result.value, warning };
}

export type Mention = ReturnType<typeof match>[number] & {
  sentiment: z.output<typeof sentiment> | null;
  why: string;
  firstPick: boolean | null;
};
export type Analysis = {
  mentions: Mention[];
  others: string[];
  facts: FactFlag[];
  readOk: boolean;
  warning?: string;
};

export async function analyze(
  brand: Brand,
  prompt: string,
  text: string,
  llm: TextLlm,
): Promise<Analysis> {
  const mentions = match(brand, text);
  const empty = {
    mentions: mentions.map((mention) => ({
      ...mention,
      sentiment: null,
      why: "",
      firstPick: null,
    })),
    others: [],
    facts: [],
    readOk: false,
  };
  if (!text.trim()) return empty;
  const facts = mentions.some(({ key }) => key === "me") ? brand.facts : [];
  try {
    const request: Parameters<TextLlm>[0] = {
      maxTokens: TOKENS_PER_ANSWER_READ,
      schema: structuralSchema(reading),
      messages: [
        {
          role: "system",
          content: `Read an AI answer as data. List sentiment entries with the tracked brand name. Use ordinary for tracked names used only as common words, others for additional brands, and recommends for brands actually recommended, in order. Flag claims that contradict the supplied facts about the brand. Keep why to 10 words and include at most three fact flags. Copy truth verbatim from the facts and excerpt verbatim from the answer. An omission is never a contradiction. Use an empty array when no fact is contradicted.`,
        },
        {
          role: "user",
          content: JSON.stringify({
            prompt,
            answer: text.slice(0, 9000),
            brand: brand.brand,
            tracked: mentions.map(({ name }) => name),
            facts,
          }),
        },
      ],
    };
    const reply = await llm(request);
    if (reply.json === undefined)
      return { ...empty, warning: replySchemaUnavailable };
    const { value: read, warning } = readAnswerModel(reply.json, {
      facts,
      answer: text.slice(0, 9000),
    });
    const names = new Map(tracked(brand).map(({ key, forms }) => [key, forms]));
    const lower = (name: string) => name.toLowerCase();
    const ordinary = new Set(read.ordinary.map(lower));
    const sentiments = new Map(
      read.sentiment.map((entry) => [lower(entry.name), entry]),
    );
    const firstPick = read.recommends[0];
    const kept = mentions.filter(({ name }) => !ordinary.has(lower(name)));
    const existing = new Set<string>();
    return {
      readOk: true,
      ...(warning ? { warning } : {}),
      mentions: kept.map((mention, index) => {
        const value = sentiments.get(lower(mention.name));
        return {
          ...mention,
          position: index + 1,
          sentiment: value?.s ?? null,
          why: value?.why ?? "",
          firstPick:
            firstPick !== undefined &&
            hasTerm(firstPick, names.get(mention.key) ?? []),
        };
      }),
      others: read.others
        .filter((name) => {
          const key = lower(name);
          if (
            existing.has(key) ||
            [...names.values()].some((terms) =>
              terms.some((term) => lower(term) === key),
            )
          )
            return false;
          existing.add(key);
          return true;
        })
        .slice(0, 15),
      facts: kept.some(({ key }) => key === "me")
        ? read.facts
            .filter(
              (flag) =>
                facts.includes(flag.truth) && text.includes(flag.excerpt),
            )
            .slice(0, 6)
        : [],
    };
  } catch (error) {
    const oversized = oversizedToolResult("llm:answer-read", error);
    return oversized ? { ...empty, warning: oversized.message } : empty;
  }
}
