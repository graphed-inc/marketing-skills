import type { DraftInput } from "./draft.js";
import type { Link } from "./brief-shared.js";
import { isProductPage } from "./draft-links.js";

const sentences = new Intl.Segmenter("en", { granularity: "sentence" });
const number = String.raw`\d+(?:[.,]\d+)*`;
const qualifier = String.raw`(?:(?:up to|at least|about|around|roughly|approximately|more than|less than|from)\s+)?`;
const unit = String.raw`kcal|cal(?:orie)?s?|kilojoules?|kj|kg|kilograms?|mg|milligrams?|mcg|micrograms?|g|grams?|ml|millilit(?:er|re)s?|l|lit(?:er|re)s?|oz|ounces?|lbs?|pounds?|fl\.?\s*oz|scoops?|servings?|portions?|packs?|packets?|doses?|tablets?|capsules?|hours?|minutes?|days?|weeks?|months?|years?|inches?|cm|mm|watts?|volts?|gb|tb|users?|seats?|percent`;
const quantity = new RegExp(
  String.raw`(?<![\p{L}\p{N}])${qualifier}(?:(?:[$€£¥]|(?:USD|EUR|GBP|CAD|AUD)\s+)${number}|single[- ]serv(?:e|ing)|${number}(?:\s*(?:[-–—]|to)\s*${number})?\s*-?\s*(?:(?:${unit})(?!\p{L})|%|(?:USD|EUR|GBP|CAD|AUD)\b))(?:\s*(?:\sper\s+|/\s*)(?:serving|scoop|pack|dose|bottle|unit|gram|kilogram|day|month|year|user|seat)s?)?`,
  "giu",
);
const productSubject =
  /^(?:(?:it|they)\b|(?:this|the|these|our|its|their) (?:product|formula|blend|drink|powder|supplement|pack|plan|subscription|serving|ingredients?)\b)/i;
const firstPersonProduct = /^(?:this|our) (?:product|formula|blend|drink|powder|supplement|pack)\b/i;
const ingredientCue =
  /\b(?:contains?|includes?|made (?:with|from|of)|formulated with|ingredients?\s*:)\s+([^.!?—]+)|\b(?:with|from|alongside)\s+([^.!?—]+)/gi;
const property =
  /\b(?:clinically (?:proven|tested)|organic|vegan|[\w]+[- ]free|non[- ]GMO|shelf[- ]stable|patented|FDA[- ]approved|waterproof|biodegradable|free of [\w -]+)\b/gi;
const productNoun =
  /\b(?:drinks?|powders?|mix(?:es)?|bars?|gels?|chews?|formulas?|blends?|products?|servings?|scoops?|packs?|capsules?|tablets?)\s*$/i;
// Nutrient classes describe a category, not a product ingredient the owner must check.
const nutrientClass =
  /\b(?:carbohydrates?|carbs?|proteins?|fats?|electrolytes?|sugars?|calories|nutrients?|nutrition|vitamins?|minerals?|fib(?:er|re)s?|sodium|fuel|energy)$/i;
// Health effects are checked even without a number; generic benefit verbs are not.
const healthClaim =
  /\b(?:prevents?|cures?|treats?|eliminates?|stops?|reduces?|lowers?|boosts?|improves?)\b\s+.+/i;
const verbs = "provides?|delivers?|offers?|contains?|includes?|supplies|has|costs?|retails?|sells?|lasts?|helps?|supports?|improves?|reduces?|prevents?|boosts?|ensures?|maintains?|promotes?|mixes|tastes?|works?|is|are|formulated|designed|made";
const nextClaim = new RegExp(`\\s+(?:and|or)\\s+(?=(?:${verbs})\\b)`, "i");

function normalized(value: string) {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/(\d),(?=\d{3}\b)/g, "$1")
    .replace(/(\d)\s*-?\s*(kcal|calories?)\b/g, "$1 calorie")
    .replace(/(\d)\s*-?\s*grams?\b/g, "$1 g")
    .replace(/(\d)\s*-?\s*milligrams?\b/g, "$1 mg")
    .replace(/(\d)\s*-?\s*millilit(?:er|re)s?\b/g, "$1 ml")
    .replace(/(\d)\s*-?\s*(g|mg|ml)\b/g, "$1 $2")
    .replace(/[^\p{L}\p{N}$€£¥%.]+/gu, " ")
    .replace(/\.(?!\d)/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

const measured = new RegExp(
  String.raw`\d\s*-?\s*(?:kg|kilograms?|mg|milligrams?|mcg|micrograms?|g|grams?|ml|millilit(?:er|re)s?|oz|ounces?|%)(?!\p{L})`,
  "iu",
);
// Words that end the phrase naming what an amount measures.
const phraseEnd = new RegExp(
  `^(?:${verbs}|a|an|the|each|every|per|and|or|but|plus|to|for|in|on|at|by|as|with|without|from|that|which|while|when|if|so|than|before|after|during|you|your|keeps?|gives?|daily|alone|off|more|less)$`,
  "i",
);
// Packaging and filler do not name an ingredient.
const unnamed =
  /^(?:total|added|net|weight|size|of|servings?|scoops?|doses?|packs?|packets?|pouch(?:es)?|bags?|tubs?|tubes?|bottles?|sachets?|products?|drinks?|powders?|mix(?:es)?|bars?|gels?|chews?|formulas?|blends?|fuel|energy|discounts?|savings)$/i;

/** The words naming what the amount at this position measures. */
function measuredWords(text: string, start: number, end: number) {
  const words: string[] = [];
  for (const [word] of text
    .slice(end)
    .match(/^(?:\s+[\p{L}][\p{L}\p{N}-]*)+/u)?.[0]
    .matchAll(/[\p{L}\p{N}-]+/gu) ?? []) {
    if (phraseEnd.test(word)) break;
    words.push(word);
  }
  const after = words.length ? text.slice(start, end) + " " + words.join(" ") : "";
  const named = words.filter((word) => !unnamed.test(word));
  if (named.length) return { label: after, words: named };
  // "caffeine: 500 mg", "caffeine (500 mg)" and "caffeine at 500 mg"
  const [label, name] =
    text.slice(0, start).match(/([\p{L}][\p{L}\p{N}-]*)\s*(?:[:(]|\bat\b)\s*$/u) ?? [];
  return label && name && !unnamed.test(name) && !phraseEnd.test(name)
    ? { label: label + text.slice(start, end), words: [name] }
    : null;
}

const wordKey = (word: string) => word.toLowerCase().replace(/s$/, "");

function references(input: DraftInput, links: Link[]) {
  const names = [input.brandName, input.domain, input.product, ...links.map(({ anchor }) => anchor)]
    .flatMap((value) => (value?.trim() ? [value.trim()] : []))
    .sort((left, right) => right.length - left.length);
  if (!names.length) return undefined;
  const patterns = names.map((name) =>
    name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/[\s-]+/g, "[\\s-]*"),
  );
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${patterns.join("|")})(?![\\p{L}\\p{N}])`, "giu");
}

function groundedText({ brief, product, profile }: DraftInput, links: Link[]) {
  return [
    ...(brief.facts ?? []),
    ...(brief.entities ?? []),
    brief.intent,
    brief.angle,
    ...brief.outline.flatMap(({ h2, h3, points = [] }) => [h2, ...h3, ...points]),
    ...brief.metaOptions,
    ...brief.titles,
    product ?? "",
    profile.brandVoice,
    profile.cta,
    ...links.map(({ anchor }) => anchor),
  ];
}

export function productClaimWarnings(
  input: DraftInput,
  links: Link[],
  copy: string[],
) {
  const productLinks = links.filter(({ url }) => isProductPage(url));
  const names = references(input, productLinks);
  if (!names) return [];
  const sources = groundedText(input, productLinks);
  const evidence = sources.map(normalized);
  // Each supplied amount, with the words of the phrase it appears in.
  const supportedAmounts = new Map<string, Set<string>>();
  for (const source of sources) {
    let previousEnd = 0;
    for (const { 0: amount, index } of source.matchAll(quantity)) {
      const end = index + amount.length;
      const measuredBy =
        measuredWords(source, index, end)?.words ??
        source.slice(previousEnd, index).match(/[\p{L}\p{N}-]+/gu) ??
        [];
      previousEnd = end;
      const key = normalized(amount);
      const words = supportedAmounts.get(key) ?? new Set();
      for (const word of measuredBy) words.add(wordKey(word));
      supportedAmounts.set(key, words);
    }
  }
  const warnings = new Map<string, string>();
  function verify(
    claim: string,
    supports = (key: string) =>
      evidence.some((source) => ` ${source} `.includes(` ${key} `)),
  ) {
    const text = claim.trim().replace(/[.,;:!?]+$/, "");
    const key = normalized(text);
    if (key && !supports(key))
      warnings.set(key, warnings.get(key) ?? `Verify product claim: "${text}"`);
  }

  function checkClause(clause: string) {
    const amounts = [...clause.matchAll(quantity)];
    for (const { 0: amount, index } of amounts) {
      const supported = supportedAmounts.get(normalized(amount));
      const subject = measured.test(amount)
        ? measuredWords(clause, index, index + amount.length)
        : null;
      const name = subject?.words.at(-1);
      if (supported && subject && name)
        verify(subject.label, () => supported.has(wordKey(name)));
      else verify(amount, () => supported !== undefined);
    }
    const properties = [...clause.matchAll(property)];
    for (const [term] of properties) verify(term);
    // "with"/"from" names an ingredient only right after the product or an amount
    // ("120 calories per bar with toasted oats"), not after a person
    // ("provides athletes with practical solutions").
    const ingredients = [...clause.matchAll(ingredientCue)].filter(
      ({ 1: direct, index }) =>
        direct !== undefined ||
        productNoun.test(clause.slice(0, index)) ||
        new RegExp(`(?:${quantity.source})\\s*$`, "iu").test(clause.slice(0, index)),
    );
    for (const [, direct, indirect] of ingredients) {
      const list = direct ?? indirect ?? "";
      for (const ingredient of list.split(/,\s*|\s+and\s+/)) {
        const item = ingredient.trim().replace(/^and\s+/i, "");
        if (!item || [...item.matchAll(quantity)].length || nutrientClass.test(item))
          continue;
        verify(item);
      }
    }
    const predicate = clause.match(healthClaim)?.[0];
    if (predicate && !amounts.length && !ingredients.length && !properties.length)
      verify(predicate);
  }

  for (const paragraph of copy.flatMap((text) => text.split(/\n+/))) {
    let attributed = false;
    for (const { segment } of sentences.segment(paragraph)) {
      const sentence = segment.trim().replace(/^#{1,6}\s+/, "");
      const body = sentence.replace(names, " ");
      attributed =
        body !== sentence ||
        firstPersonProduct.test(body) ||
        (attributed && productSubject.test(body));
      if (!attributed || evidence.includes(normalized(sentence))) continue;
      for (const clause of body.split(nextClaim)) checkClause(clause);
    }
  }
  return [...warnings.values()];
}
