import type { Market } from "./inputs.js";

// DataForSEO country codes and the corresponding Serper country parameters.
const countries = {
  2840: "us",
  2826: "uk",
  2124: "ca",
  2036: "au",
  2276: "de",
  2250: "fr",
  2724: "es",
  2528: "nl",
  2380: "it",
  2484: "mx",
  2076: "br",
  2356: "in",
  2554: "nz",
} as const;

export function configuredMarket(
  input: Partial<Market>,
  settings: Market,
): Market {
  return {
    location: input.location ?? settings.location,
    language: input.language ?? settings.language,
  };
}

export function labsMarket(input: Market) {
  return { locationCode: input.location, languageCode: input.language };
}

export function serperMarket(input: Market) {
  return { gl: countries[input.location], hl: input.language };
}

export function cleanDomain(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/[/?#].*$/, "")
    .replace(/\.$/, "");
}

export function competitorDomains(domain: string, competitors: string[]) {
  return [...new Set(competitors)].filter((value) => value !== domain);
}

export function selectCompetitors(
  project: { domain: string; competitors: string[] },
  selection?: string[],
) {
  const saved = competitorDomains(project.domain, project.competitors);
  const selected = selection === undefined ? saved : [...new Set(selection)];
  if (!selected.length || selected.some((domain) => !saved.includes(domain)))
    throw new Error("Choose at least one competitor from Project settings");
  return selected;
}

export function hostname(url: string) {
  try {
    return new URL(url).hostname
      .toLowerCase()
      .replace(/^www\./, "")
      .replace(/\.$/, "");
  } catch {
    return "";
  }
}

export function matchesDomain(host: string, domain: string) {
  return host === domain || host.endsWith(`.${domain}`);
}
