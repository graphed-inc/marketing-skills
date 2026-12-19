import type { FetchPage } from "./homepage.js";

const namedEntities: Record<string, string> = {
  amp: "&",
  quot: '"',
  apos: "'",
  lt: "<",
  gt: ">",
  nbsp: " ",
};

function decode(text: string) {
  return text.replace(
    /&(#x[\da-f]+|#\d+|[a-z]+);/gi,
    (entity: string, name: string) => {
      if (!name.startsWith("#"))
        return namedEntities[name.toLowerCase()] ?? entity;
      const code =
        name[1]?.toLowerCase() === "x"
          ? Number.parseInt(name.slice(2), 16)
          : Number(name.slice(1));
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
    },
  );
}

export function extractHeadings(html: string) {
  const clean = html.replace(
    /<!--[^]*?-->|<(script|style|template)\b[^>]*>[^]*?<\/\1\s*>/gi,
    "",
  );
  return Array.from(
    clean.matchAll(/<h([23])\b[^>]*>([^]*?)<\/h\1\s*>/gi),
    ([, level, value = ""]) => ({
      level: Number(level),
      text: decode(value.replace(/<[^>]*>/g, " "))
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 220),
    }),
  )
    .filter(({ text }) => text)
    .slice(0, 30);
}

export function pageUrl(value: string, base?: string, domain?: string) {
  const url = URL.parse(value, base);
  if (
    !url ||
    !["https:", "http:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.port
  )
    return null;
  if (
    domain &&
    url.hostname.replace(/^www\./, "") !== domain.replace(/^www\./, "")
  )
    return null;
  url.hash = "";
  return url.href;
}

export async function readPage(
  url: string,
  fetchPage: FetchPage,
  domain?: string,
  deadline = Date.now() + 20_000,
) {
  try {
    const seen = new Set<string>();
    for (
      let hop = 0;
      hop < 4 && !seen.has(url) && Date.now() < deadline;
      hop++
    ) {
      seen.add(url);
      const response = await fetchPage(url);
      if (response.status === 200) return response.body;
      const location = response.headers?.location;
      if (response.status < 300 || response.status >= 400 || !location) break;
      const next = pageUrl(location, url, domain);
      if (!next) break;
      url = next;
    }
  } catch {
    // Some public pages block automated reads.
  }
  return "";
}

export async function readSitemap(
  domain: string,
  sitemapUrl: string,
  fetchPage: FetchPage,
) {
  const first = pageUrl(sitemapUrl, undefined, domain);
  if (!first) return [];
  const pending = [first];
  const seen = new Set(pending);
  const pages = new Set<string>();
  const deadline = Date.now() + 18_000;
  while (pending.length && pages.size < 500 && Date.now() < deadline) {
    const batch = await Promise.all(
      pending
        .splice(0, 5)
        .map((url) => readPage(url, fetchPage, domain, deadline)),
    );
    for (const xml of batch) {
      const isIndex = /<sitemapindex\b/i.test(xml);
      if (!isIndex && !/<urlset\b/i.test(xml)) continue;
      const pattern = isIndex
        ? /<sitemap\b[^>]*>\s*<loc\b[^>]*>([^]*?)<\/loc>/gi
        : /<url\b[^>]*>\s*<loc\b[^>]*>([^]*?)<\/loc>/gi;
      for (const [, loc = ""] of xml.matchAll(pattern)) {
        const url = pageUrl(
          decode(loc.trim().replace(/^<!\[CDATA\[([^]*?)\]\]>$/, "$1")),
          undefined,
          domain,
        );
        if (!url) continue;
        if (!isIndex) {
          pages.add(url);
          if (pages.size === 500) return [...pages];
        } else if (!seen.has(url) && seen.size < 15) {
          seen.add(url);
          pending.push(url);
        }
      }
    }
  }
  return [...pages];
}

export type Page = {
  url: string;
  title: string;
  clicks: number;
  sources: ("sitemap" | "gsc" | "draft")[];
};

const stopWords = new Set([
  "the",
  "and",
  "for",
  "with",
  "from",
  "how",
  "what",
  "your",
  "into",
  "that",
]);
export function tokens(value: string) {
  return new Set(
    (value.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? []).filter(
      (word) => !stopWords.has(word),
    ),
  );
}

export function headingKey(value: string) {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim();
}

export function selectLinks(
  keyword: string,
  outline: string[],
  pages: Page[],
  limit = 8,
) {
  const primary = tokens(keyword);
  const related = tokens(outline.join(" "));
  return pages
    .flatMap((page) => {
      const path = URL.parse(page.url)?.pathname ?? "";
      let score = 0;
      for (const word of tokens(`${page.title} ${path}`)) {
        score += primary.has(word) ? 4 : related.has(word) ? 1 : 0;
      }
      if (score === 0) return [];
      return [
        {
          ...page,
          score: score + Math.min(3, Math.log10(1 + Math.max(0, page.clicks))),
        },
      ];
    })
    .sort((a, b) => b.score - a.score || a.url.localeCompare(b.url))
    .slice(0, limit);
}

/** Matches a page whether or not its URL has www or a trailing slash. */
export function pageKey(url: string) {
  return url.replace(/^https?:\/\/(?:www\.)?/, "").replace(/\/(?=\?|$)/, "");
}

export function mergePages(domain: string, pages: Page[]) {
  const byUrl = new Map<string, Page>();
  for (const page of pages) {
    const url = pageUrl(page.url, `https://${domain}/`, domain);
    if (!url) continue;
    const key = pageKey(url);
    const previous = byUrl.get(key);
    byUrl.set(key, {
      url: previous?.url ?? url,
      title: page.title || previous?.title || "",
      clicks: Math.max(page.clicks, previous?.clicks ?? 0),
      sources: [...new Set([...(previous?.sources ?? []), ...page.sources])],
    });
  }
  return [...byUrl.values()];
}
