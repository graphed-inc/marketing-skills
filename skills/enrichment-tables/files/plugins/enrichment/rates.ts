// Offline snapshot dated 2026-12-12 (America/Los_Angeles).
// Source: registry/skills/enrichment-tables/app/packages/core/src/presets.ts (rate).
// Cross-check: SEO Research uses 0.115 for Serper search.
// Ad Spy prices exa:search, a different operation from exa:answer.
const rates: Readonly<Record<string, number>> = {
  "getleads:enrich.from-person": 0.000115,
  "getleads:enrich.from-linkedin": 0.000115,
  "leadmagic:people.email-finder": 3.45,
  "apollo:people.match": 0.92,
  "million-verifier:validate": 0.046,
  "apollo:people.phone": 0.92,
  "leadmagic:people.mobile-finder": 3.45,
  "scrapecreators:v1/linkedin/profile": 0.2162,
  "leadmagic:people.profile-search": 3.45,
  "leadmagic:people.role-finder": 3.45,
  "apollo:organizations.enrich": 0.92,
  "leadmagic:companies.company-search": 3.45,
  "scrapecreators:v1/linkedin/company": 0.2162,
  "dataforseo:technologies.domain_technologies.live": 1.38,
  "leadmagic:companies.company-funding": 3.45,
  "dataforseo:labs.domain_rank_overview.live": 1.3938,
  "serper:search": 0.115,
  "serper:news": 0.115,
  "serper:scrape": 0.115,
  "exa:answer": 0.575,
  "getleads:contacts.search": 0.000115,
  "apollo:people.search": 0,
  "apify:compass~crawler-google-places": 0.23,
};

const perItem = new Set([
  "getleads:contacts.search",
  "apify:compass~crawler-google-places",
]);

export function toolCredits(toolId: string, items = 1): number {
  if (!toolId) return 0;
  const rate = Object.hasOwn(rates, toolId) ? rates[toolId] : undefined;
  if (rate === undefined) throw new Error(`No offline rate for ${toolId}.`);
  return rate * (perItem.has(toolId) ? items : 1);
}

export function fixedToolCredits(toolId: string) {
  if (perItem.has(toolId))
    throw new Error("Use Lead search for tools billed per result.");
  return toolCredits(toolId);
}
