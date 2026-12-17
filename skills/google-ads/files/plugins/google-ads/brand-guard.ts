import type { Settings } from "./settings-shared.js";

export function normKey(value: string): string {
  return value.toLowerCase().replace(/\s+/g, " ").trim();
}
const COMPOUND_SUFFIX = /^(ai|app|lab|labs|\d+)$/;
export function tokenize(text: string): string[] {
  return normKey(text)
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter(Boolean);
}

function tokenMatchesName(token: string, needle: string): boolean {
  if (token === needle) return true;
  if (needle.length >= 4 && token.startsWith(needle)) {
    return COMPOUND_SUFFIX.test(token.slice(needle.length));
  }
  return false;
}

function phraseMatchesTokens(hay: string[], needle: string[]): boolean {
  if (!needle.length || hay.length < needle.length) return false;
  const first = needle[0];
  if (needle.length === 1 && first) {
    return hay.some((token) => tokenMatchesName(token, first));
  }
  for (let i = 0; i <= hay.length - needle.length; i += 1) {
    if (needle.every((part, offset) => hay[i + offset] === part)) return true;
  }
  return false;
}

/** Token-sequence match — `luma` does not hit `luminance`. */
export function containsNamePhrase(text: string, phrases: string[]): boolean {
  if (!phrases.length) return false;
  const hay = tokenize(text);
  if (!hay.length) return false;
  return phrases.some((phrase) => phraseMatchesTokens(hay, tokenize(phrase)));
}

export function brandBlock(config: Settings, term: string) {
  if (containsNamePhrase(term, config.brandTerms)) return "own_brand";
  if (containsNamePhrase(term, config.competitorNames))
    return "competitor_brand";
  if (containsNamePhrase(term, config.blockedTerms)) return "blocked_term";
  return null;
}
