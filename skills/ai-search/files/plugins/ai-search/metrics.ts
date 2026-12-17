import type { Mention } from "./analyze.js";
import type { Citation } from "./engines.js";
import type { Project } from "./inputs.js";
import { matchesDomain } from "./market.js";

type Brand = Pick<Project, "brand" | "domain" | "competitors">;
type Sample = {
  ok: boolean;
  branded: boolean;
  engine: string;
  promptId: string;
  mentions: readonly Mention[];
  sources: readonly Citation[];
};
export const percent = (n: number, total: number) =>
  total ? Math.round((1000 * n) / total) / 10 : 0;

export function trackedEntities(brand: Brand) {
  return [
    { key: "me", name: brand.brand, domain: brand.domain },
    ...brand.competitors.map((item) => ({ ...item, key: item.domain })),
  ];
}

export function score(brand: Brand, samples: Sample[]) {
  const answers = samples.filter((sample) => sample.ok && !sample.branded);
  const entities = trackedEntities(brand);
  const keys = new Set(entities.map(({ key }) => key));
  const total = answers.reduce(
    (sum, row) => sum + row.mentions.filter(({ key }) => keys.has(key)).length,
    0,
  );
  return entities.map((entity) => {
    const mentions = answers.flatMap((row) =>
      row.mentions.filter(({ key }) => key === entity.key),
    );
    const n = mentions.length;
    return {
      ...entity,
      answers: answers.length,
      mentions: n,
      visibility: percent(n, answers.length),
      sov: percent(n, total),
      position: n
        ? Math.round(
            (10 * mentions.reduce((sum, row) => sum + row.position, 0)) / n,
          ) / 10
        : null,
      cited: percent(
        answers.filter((row) =>
          row.sources.some(({ domain }) =>
            matchesDomain(domain, entity.domain),
          ),
        ).length,
        answers.length,
      ),
      firstPicks: mentions.filter(({ firstPick }) => firstPick).length,
    };
  });
}

function rivalOnlyMentions(rivals: Set<string>, sample: Sample) {
  if (
    !sample.ok ||
    sample.branded ||
    sample.mentions.some(({ key }) => key === "me")
  )
    return [];
  return sample.mentions.filter(({ key }) => rivals.has(key));
}

export function citationReport(brand: Brand, samples: Sample[]) {
  const valid = samples.filter(({ ok }) => ok);
  const domains = new Map<
    string,
    {
      domain: string;
      answers: number;
      withBrand: number;
      competitorOnly: number;
    }
  >();
  const urls = new Map<
    string,
    {
      url: string;
      domain: string;
      title: string;
      answers: number;
      engines: Set<string>;
    }
  >();
  const competitors = new Set(brand.competitors.map(({ domain }) => domain));
  for (const row of valid) {
    const own = row.mentions.some(({ key }) => key === "me");
    const rivalOnly = rivalOnlyMentions(competitors, row).length > 0;
    const seenDomains = new Set<string>();
    const seenUrls = new Set<string>();
    for (const source of row.sources) {
      if (!seenUrls.has(source.url)) {
        const url = urls.get(source.url) ?? {
          url: source.url,
          domain: source.domain,
          title: source.title,
          answers: 0,
          engines: new Set(),
        };
        url.answers++;
        url.engines.add(row.engine);
        if (!url.title) url.title = source.title;
        urls.set(source.url, url);
        seenUrls.add(source.url);
      }
      if (seenDomains.has(source.domain)) continue;
      const domain = domains.get(source.domain) ?? {
        domain: source.domain,
        answers: 0,
        withBrand: 0,
        competitorOnly: 0,
      };
      domain.answers++;
      if (own) domain.withBrand++;
      if (rivalOnly) domain.competitorOnly++;
      domains.set(source.domain, domain);
      seenDomains.add(source.domain);
    }
  }
  const byDomain = [...domains.values()].sort(
    (a, b) => b.answers - a.answers || a.domain.localeCompare(b.domain),
  );
  const byUrl = [...urls.values()]
    .sort((a, b) => b.answers - a.answers || a.url.localeCompare(b.url))
    .map((row) => ({ ...row, engines: [...row.engines] }));
  const owned = (domain: string) => matchesDomain(domain, brand.domain);
  return {
    answers: valid.length,
    domains: byDomain,
    urls: byUrl,
    yourPages: byUrl.filter(({ domain }) => owned(domain)),
    outreach: byDomain
      .filter(
        ({ domain, competitorOnly }) =>
          competitorOnly > 0 &&
          !owned(domain) &&
          !brand.competitors.some((competitor) =>
            matchesDomain(domain, competitor.domain),
          ),
      )
      .sort((a, b) => b.competitorOnly - a.competitorOnly),
  };
}

export function groupRivalWins(
  brand: Brand,
  samples: readonly (Sample & { promptText: string })[],
) {
  const rivals = new Set(brand.competitors.map(({ domain }) => domain));
  const wins = new Map<
    string,
    {
      promptId: string;
      promptText: string;
      answers: number;
      rivals: Set<string>;
      bestPositions: Map<string, number | null>;
    }
  >();
  for (const sample of samples) {
    const mentions = rivalOnlyMentions(rivals, sample);
    if (!mentions.length) continue;
    const { promptId, promptText, engine } = sample;
    const entry = wins.get(promptId) ?? {
      promptId,
      promptText,
      answers: 0,
      rivals: new Set<string>(),
      bestPositions: new Map<string, number | null>(),
    };
    entry.answers++;
    let best = entry.bestPositions.get(engine) ?? null;
    for (const { key, position } of mentions) {
      entry.rivals.add(key);
      if (Number.isFinite(position) && position > 0)
        best = best === null ? position : Math.min(best, position);
    }
    entry.bestPositions.set(engine, best);
    wins.set(promptId, entry);
  }
  return [...wins.values()];
}

export function rivalPromptWins(
  brand: Brand,
  samples: readonly (Sample & { promptText: string })[],
) {
  return groupRivalWins(brand, samples)
    .sort(
      (a, b) => b.answers - a.answers || a.promptId.localeCompare(b.promptId),
    )
    .slice(0, 10)
    .map(({ promptId, promptText, answers }) => ({
      promptId,
      promptText,
      answers,
    }));
}
