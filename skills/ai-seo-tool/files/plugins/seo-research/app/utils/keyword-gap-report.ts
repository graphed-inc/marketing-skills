import { cleanDomain } from "../../market.js";
import { asRow, asRows, type SeoJson, type SeoRow } from "./seo-data.js";

const countryDomainCategories = new Set([
  "ac", "co", "com", "edu", "gov", "net", "org",
]);
const brandSuffix = /-?(?:nutrition|apparel|sportswear)$/;
const merchTerms =
  /\b(?:shirts?|tees?|hoodies?|hats?|caps?|stickers?|mugs?|bottles?|flasks?|gradients?|socks?)\b/;
const profilePath = /\/(?:athletes?|team|ambassadors?)\/[^/]+/i;
const editorialPath = /\/(?:pages|blogs?|stories|news)\//i;
const profileWords =
  /\b(?:athletes?|team|ambassadors?|meet|interview|spotlight)\b/;
const namePhrase = /^\p{L}+(?: \p{L}+){1,2}$/u;
const organizationName =
  /^(\p{L}+(?: \p{L}+)?) (?:fitness|gym|team|club|crossfit|racing|tri)$/u;
const topicStopWords = new Set([
  "and", "for", "with", "from", "the", "that", "their", "this", "they",
]);
const productPath = /\/products\/([^/]+)/i;

function words(value: string) {
  return value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function domainBrandTerms(domain: string) {
  const labels = cleanDomain(domain).split(".");
  const extension = labels.at(-1) ?? "";
  const category = labels.at(-2) ?? "";
  // Handle common two-part country suffixes such as co.uk and com.au.
  const label =
    extension.length === 2 && countryDomainCategories.has(category)
      ? labels.at(-3) ?? ""
      : category;
  return [label, label.replace(brandSuffix, "")]
    .map(words)
    .filter((term) => term.length > 2);
}

function offTopicMerch(phrase: string, topicWords: Set<string>) {
  return phrase.split(" ").some((word) =>
    merchTerms.test(word) &&
    !topicWords.has(word) &&
    !topicWords.has(word.endsWith("s") ? word.slice(0, -1) : word + "s"),
  );
}

function offTopicRanking(
  url: string | null,
  phrase: string,
  topicWords: Set<string>,
) {
  if (!url) return false;
  const { pathname, hostname } = new URL(url);
  const slug = words(pathname.split("/").filter(Boolean).at(-1) ?? "");
  const editorial = editorialPath.test(pathname);
  const nameInProfile =
    namePhrase.test(phrase) &&
    editorial &&
    ` ${slug} `.includes(` ${phrase} `) &&
    profileWords.test(slug.replace(phrase, ""));
  // A gym or team ranks through an editorial page that names it (an event, a
  // race report) without being about the search itself, e.g. "acme
  // fitness" via /blogs/training-for-the-acme-relay.
  const organization = phrase.match(organizationName)?.[1];
  const nameInEvent =
    organization !== undefined &&
    editorial &&
    !organization.split(" ").some((word) => topicWords.has(word)) &&
    ` ${slug} `.includes(` ${organization} `) &&
    !` ${slug} `.includes(` ${phrase} `);
  const matchesHost =
    namePhrase.test(phrase) &&
    domainBrandTerms(hostname).some(
      (brand) => brand.replaceAll(" ", "") === phrase.replaceAll(" ", ""),
    );
  const product = pathname.match(productPath)?.[1];
  return (
    profilePath.test(pathname) ||
    nameInProfile ||
    nameInEvent ||
    matchesHost ||
    (product !== undefined && offTopicMerch(words(product), topicWords))
  );
}

function metric(value?: SeoJson) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function rankingUrl(value?: SeoJson) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? value : null;
  } catch {
    return null;
  }
}

export function keywordGapReport(
  data: SeoRow,
  sort: "volume" | "kd",
  showNoise = false,
  topics = "",
) {
  const domains = new Set(
    Array.isArray(data.competitors)
      ? data.competitors.filter((value) => typeof value === "string")
      : [],
  );
  const rows = asRows(data.shortlist).flatMap((row) => {
    if (typeof row.keyword !== "string" || !row.keyword) return [];
    const rankings = Object.fromEntries(
      Object.entries(asRow(row.competitors)).map(([domain, value]) => {
        domains.add(domain);
        const { position, url } = asRow(value);
        return [domain, { position: metric(position), url: rankingUrl(url) }];
      }),
    );
    const { minimum, median } = asRow(row.barrier);
    return [
      {
        keyword: row.keyword,
        volume: metric(row.volume),
        kd: metric(row.kd) ?? metric(row.difficulty),
        intent: typeof row.intent === "string" ? row.intent : null,
        rankings,
        gap: row.gap === "missing" || row.gap === "weak" ? row.gap : null,
        yourPosition: metric(row.yourPosition),
        yourUrl: rankingUrl(row.yourUrl),
        barrier: { minimum: metric(minimum), median: metric(median) },
      },
    ];
  });
  rows.sort((a, b) => {
    const left = a[sort];
    const right = b[sort];
    if (left === null || right === null)
      return Number(left === null) - Number(right === null);
    return (
      (sort === "volume" ? right - left : left - right) ||
      a.keyword.localeCompare(b.keyword, "en-US")
    );
  });
  const brandDomains =
    typeof data.domain === "string" ? [data.domain, ...domains] : [...domains];
  const brands = [...new Set(brandDomains.flatMap(domainBrandTerms))];
  const topicWords = new Set(
    words(topics)
      .split(" ")
      .filter((word) => word.length >= 3 && !topicStopWords.has(word)),
  );
  const relevantRows = rows.filter(({ keyword, intent, rankings, yourUrl }) => {
    const phrase = words(keyword);
    const navigationalName =
      intent === "navigational" &&
      namePhrase.test(phrase) &&
      !phrase.split(" ").some((word) => topicWords.has(word));
    return !(
      brands.some((brand) => ` ${phrase} `.includes(` ${brand} `)) ||
      offTopicMerch(phrase, topicWords) ||
      navigationalName ||
      offTopicRanking(yourUrl, phrase, topicWords) ||
      Object.values(rankings).some(({ url }) => offTopicRanking(url, phrase, topicWords))
    );
  });
  return {
    domains: [...domains],
    rows: showNoise ? rows : relevantRows,
    hiddenCount: rows.length - relevantRows.length,
  };
}
