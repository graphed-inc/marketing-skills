import { cleanDomain } from "./market.js";

export function brandTermsFor(domain: string, terms: string[] = []) {
  return [
    ...new Set(
      [cleanDomain(domain).split(".")[0] ?? "", ...terms]
        .map((term) => term.trim().toLowerCase())
        .filter((term) => term.length > 2),
    ),
  ];
}
