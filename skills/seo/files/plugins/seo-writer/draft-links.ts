import type { Link } from "./brief-shared.js";
import { sectionGroups } from "./draft-shared.js";
import type { DraftInput } from "./draft.js";
import { headingKey, mergePages, pageUrl, selectLinks } from "./pages.js";

export function isProductPage(url: string) {
  return /\/(?:products?|store|shop)\//i.test(URL.parse(url)?.pathname ?? "");
}

export function assignDraftLinks({
  brief,
  pages = [],
  domain,
  keyword,
  ownUrl,
}: DraftInput) {
  const base = domain ? `https://${domain}/` : undefined;
  const own = ownUrl && pageUrl(ownUrl, base, domain);
  const key = (url: string) =>
    url.replace(/^https?:\/\/(?:www\.)?/, "").replace(/\/(?=\?|$)/, "");
  const sections = new Map(
    sectionGroups(brief).flatMap((group, index) =>
      group.map(({ h2 }) => [headingKey(h2), { h2, index }] as const),
    ),
  );
  const candidates = new Set<string>();
  const placed = new Set<string>();
  const counts = new Map<number, number>();
  const links: Link[] = [];
  function assign(link: Link) {
    const url = key(link.url);
    const group = sections.get(headingKey(link.section));
    if (!group || url === (own && key(own))) return;
    candidates.add(url);
    const count = counts.get(group.index) ?? 0;
    if (placed.has(url) || count >= 2 || links.length >= 4) return;
    placed.add(url);
    counts.set(group.index, count + 1);
    links.push(link);
  }
  for (const link of brief.links.outbound) {
    const url = pageUrl(link.url, undefined, domain);
    const section = sections.get(headingKey(link.section));
    if (url && section) assign({ ...link, url, section: section.h2 });
  }

  const published = pages.filter(
    ({ sources }) => sources.includes("sitemap") || sources.includes("gsc"),
  );
  const inventory = domain ? mergePages(domain, published) : published;
  const matches = brief.outline.flatMap(({ h2, h3, points = [] }) =>
    selectLinks("", [h2, ...h3, ...points], inventory, inventory.length).map(
      (page) => ({ ...page, section: h2 }),
    ),
  );
  matches.sort((left, right) => right.score - left.score);
  // Pages that match only the primary keyword can still fit the article's opening.
  const opening = brief.outline[0]?.h2;
  if (opening)
    matches.push(
      ...selectLinks(keyword, [], inventory, inventory.length).map((page) => ({
        ...page,
        section: opening,
      })),
    );
  for (const page of matches) {
    const url = pageUrl(page.url, base, domain);
    const slug =
      url && URL.parse(url)?.pathname.split("/").filter(Boolean).at(-1);
    const anchor = page.title.trim() || slug?.replace(/[-_]+/g, " ").trim();
    if (url && anchor)
      assign({ url, anchor: anchor.slice(0, 240), section: page.section });
  }
  return { links, candidateCount: candidates.size };
}
