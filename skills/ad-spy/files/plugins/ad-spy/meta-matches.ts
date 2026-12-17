import type { Competitor } from "./inputs.js";

type MetaCandidate = { id: string; name: string; verified?: boolean };
type AdvertiserAd = MetaCandidate & { urls: string[]; copy: string[] };
type AdvertiserPage = MetaCandidate & { exactDomain: boolean };

function nameTokens(name: string) {
  return name.normalize("NFKD").toLowerCase().replace(/\p{M}/gu, "")
    .match(/[\p{L}\p{N}]+/gu) ?? [];
}

function advertiserPagesFor(
  domain: string,
  exactName: string,
  ads: AdvertiserAd[],
) {
  const pages = new Map<string, AdvertiserPage>();
  const matchesDomain = (host: string) =>
    host === domain || host.endsWith(`.${domain}`);
  for (const { id, name, urls, copy } of ads) {
    if (nameTokens(name).join("") === exactName) continue;
    const hosts = urls.flatMap((url) => {
      const parsed = URL.parse(url);
      return parsed && ["http:", "https:"].includes(parsed.protocol)
        ? [parsed.hostname.replace(/^www\./, "").replace(/\.$/, "")]
        : [];
    });
    const exactDomain = hosts.includes(domain);
    const domainsInCopy = copy.flatMap(
      (text) => text.toLowerCase().match(/[a-z0-9-]+(?:\.[a-z0-9-]+)+/g) ?? [],
    );
    if (![...hosts, ...domainsInCopy].some(matchesDomain)) continue;
    const previous = pages.get(id);
    if (!previous || exactDomain) pages.set(id, { id, name, exactDomain });
  }
  return [...pages.values()].sort((a, b) => Number(b.exactDomain) - Number(a.exactDomain));
}

export function matchMetaPages<T extends MetaCandidate>(
  competitor: Pick<Competitor, "name" | "domain">,
  candidates: T[],
  ads: AdvertiserAd[] = [],
) {
  const name = nameTokens(competitor.name);
  const exactName = name.join("");
  const label = competitor.domain.split(".")[0] ?? "";
  const nameSet = new Set(name);
  const tokens = new Set([...name, ...nameTokens(label), label, exactName]);
  const advertiserPages = advertiserPagesFor(competitor.domain, exactName, ads);
  const advertiserIds = new Set(advertiserPages.map(({ id }) => id));
  const ranked = candidates.flatMap((candidate) => {
    if (advertiserIds.has(candidate.id)) return [];
    const words = nameTokens(candidate.name);
    const exact = exactName !== "" && words.join("") === exactName;
    if (!exact && !words.some((word) => tokens.has(word))) return [];
    const pageTokens = new Set(words);
    const shared = [...pageTokens].filter((word) => nameSet.has(word)).length;
    const similarity = shared / new Set([...nameSet, ...pageTokens]).size;
    const rank = exact ? (candidate.verified ? 3 : 2)
      : candidate.verified && similarity >= 2 / 3 ? 1 : 0;
    return [{ candidate, rank, similarity }];
  }).sort((a, b) => b.rank - a.rank || b.similarity - a.similarity);
  const best = ranked[0];
  return {
    candidates: ranked.map(({ candidate }) => candidate),
    defaultPageId: best && best.rank > 0 ? best.candidate.id : undefined,
    advertiserPages,
  };
}
