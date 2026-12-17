import type { PublicFetchResult } from "@graphed/cloud-sdk";
import {
  auditHealthBasis,
  auditIssue,
  type AuditIssueCode,
} from "./audit-issues.js";

type PageResponse = Pick<PublicFetchResult, "status" | "body"> &
  Partial<Pick<PublicFetchResult, "headers" | "bytes">>;
type FetchPage = (url: string) => Promise<PageResponse>;

function siteUrl(value: string, base: string, domain: string) {
  try {
    const url = new URL(value.replaceAll("&amp;", "&"), base);
    if (
      url.protocol !== "https:" ||
      url.port ||
      url.username ||
      url.password ||
      (url.hostname !== domain && url.hostname !== `www.${domain}`)
    )
      return null;
    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
}

export async function homepageText(domain: string, fetchPage: FetchPage) {
  const signal = AbortSignal.timeout(15_000);
  let url = `https://${domain}/`;
  try {
    for (let hop = 0; hop < 4; hop++) {
      signal.throwIfAborted();
      const response = await fetchPage(url);
      if (
        response.status === 200 &&
        /html/i.test(response.headers?.["content-type"] ?? "")
      )
        return response.body
          .replace(/<(script|style|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
          .replace(/<[^>]*>/g, " ")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 6000);
      const location = response.headers?.location;
      if (response.status < 300 || response.status >= 400 || !location) break;
      const next = siteUrl(location, url, domain);
      if (!next || url === next) break;
      url = next;
    }
  } catch {
    // Setup can continue with manually entered project details.
  }
  return "";
}

type CrawlIssue = ReturnType<typeof auditIssue>;
export type CrawlPage = {
  url: string;
  final: string;
  status: number;
  title: string;
  description: string;
  canonical: string | null;
  links: string[];
  words: number;
  inlinks: number;
  sitemap: boolean;
  issues: CrawlIssue[];
};

function absoluteUrl(value: string, base: string) {
  try {
    const url = new URL(value.replaceAll("&amp;", "&"), base);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
}

function isRedirect(status: number) {
  return status >= 300 && status < 400;
}

function attribute(tag: string, key: string) {
  const match = tag.match(
    new RegExp(`\\s${key}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"),
  );
  return match?.[1] ?? match?.[2] ?? match?.[3];
}

export async function crawlSite(
  domain: string,
  maxPages: number,
  fetchPage: FetchPage,
) {
  const home = `https://${domain}/`;
  const signal = AbortSignal.timeout(23_000);
  async function follow(
    start: string,
    allows?: (url: string) => boolean,
  ): Promise<
    PageResponse & {
      url: string;
      hops: number;
      loop: boolean;
      location?: string | null;
    }
  > {
    let url = start;
    const visited = new Set<string>();
    for (let hop = 0; hop < 6 && !visited.has(url); hop++) {
      visited.add(url);
      const response = signal.aborted
        ? { status: 0, body: "" }
        : await fetchPage(url).catch(
            (): PageResponse => ({ status: 0, body: "" }),
          );
      const location = response.headers?.location;
      if (!isRedirect(response.status) || !location)
        return { ...response, url, hops: hop, loop: false };
      const next = siteUrl(location, url, domain);
      if (!next || (allows && !allows(next)))
        return {
          ...response,
          url,
          hops: hop,
          loop: false,
          location: absoluteUrl(location, url),
        };
      url = next;
    }
    return {
      status: 0,
      body: "",
      url,
      hops: visited.size,
      loop: true,
    };
  }
  type Fetched = {
    status: number;
    redirect: string | null;
    redirected: boolean;
  };
  const fetched = new Map<string, Fetched>();
  function remember(url: string, response: Awaited<ReturnType<typeof follow>>) {
    const redirected =
      response.hops > 0 || response.url !== url || isRedirect(response.status);
    const redirect =
      response.location ?? (response.url !== url ? response.url : null);
    const target = { status: response.status, redirect, redirected };
    fetched.set(url, target);
    if (
      response.url !== url &&
      response.status === 200 &&
      !fetched.has(response.url)
    )
      fetched.set(response.url, {
        status: 200,
        redirect: null,
        redirected: false,
      });
    return target;
  }
  function redirectDetail(url: string, target: Fetched) {
    return target.redirect
      ? `${url} redirects to ${target.redirect}`
      : `${url} returned a redirect without a resolved destination`;
  }
  const site: CrawlIssue[] = [];
  const pages: CrawlPage[] = [];
  const finish = (sitemapUrls: number, robots: boolean) => {
    const issues = [...site, ...pages.flatMap((page) => page.issues)];
    const counts: Record<string, number> = {};
    for (const { code } of issues) counts[code] = (counts[code] ?? 0) + 1;
    return {
      home: pages[0]?.final ?? home,
      crawled: pages.length,
      sitemapUrls,
      robots,
      healthBasis: auditHealthBasis,
      health: pages.length
        ? Math.round(
            (100 *
              pages.filter((page) =>
                page.issues.every(({ severity }) => severity !== "error"),
              ).length) /
              pages.length,
          )
        : null,
      pages,
      site,
      issues,
      counts,
    };
  };
  if (!maxPages) return finish(0, false);

  const robots = await follow(new URL("robots.txt", home).href);
  if (robots.status !== 200)
    site.push(auditIssue("robots_missing", robots.url));
  const rules: { allow: boolean; path: string }[] = [];
  const seeds: string[] = [];
  let applies = false;
  let previousAgent = false;
  for (const line of robots.body.split(/\r?\n/)) {
    const [, key, value] =
      line.match(/^\s*([\w-]+)\s*:\s*([^#]*?)\s*(?:#.*)?$/) ?? [];
    const directive = key?.toLowerCase();
    if (!value) continue;
    if (directive === "user-agent") {
      applies =
        (previousAgent && applies) ||
        ["*", "graphedseo"].includes(value.toLowerCase());
      previousAgent = true;
    } else {
      previousAgent = false;
      if (directive === "sitemap") {
        const url = siteUrl(value, home, domain);
        if (url) seeds.push(url);
      }
      if (applies && (directive === "disallow" || directive === "allow"))
        rules.push({ allow: directive === "allow", path: value });
    }
  }
  function allowed(url: string) {
    const { pathname, search } = new URL(url);
    const match = rules
      .filter(({ path }) => {
        const end = path.endsWith("$");
        const literal = end ? path.slice(0, -1) : path;
        const pattern = literal
          .split("*")
          .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
          .join(".*");
        return new RegExp(`^${pattern}${end ? "$" : ""}`).test(
          pathname + search,
        );
      })
      .sort(
        (a, b) =>
          b.path.length - a.path.length || Number(b.allow) - Number(a.allow),
      )[0];
    return match?.allow ?? true;
  }
  if (!allowed(home)) site.push(auditIssue("robots_blocks_home", home));

  const sitemap = new Set<string>();
  const seenMaps = new Set<string>();
  if (!seeds.length)
    seeds.push(
      new URL("sitemap.xml", home).href,
      new URL("sitemap_index.xml", home).href,
    );
  while (
    seeds.length &&
    seenMaps.size < 12 &&
    sitemap.size < 5000 &&
    !signal.aborted
  ) {
    const next = seeds.shift();
    if (!next || seenMaps.has(next) || !allowed(next)) continue;
    seenMaps.add(next);
    const response = await follow(next, allowed);
    if (response.status !== 200) continue;
    const entries = [
      ...response.body.matchAll(/<loc>\s*([^<]+)\s*<\/loc>/gi),
    ].flatMap((match) => siteUrl(match[1] ?? "", next, domain) ?? []);
    if (/<sitemapindex\b/i.test(response.body))
      seeds.push(...entries.slice(0, 100));
    else
      for (const url of entries.slice(0, 5000 - sitemap.size)) sitemap.add(url);
  }
  if (!sitemap.size) site.push(auditIssue("sitemap_missing", home));
  const frontier = new Set([home, ...sitemap]);
  while (frontier.size && pages.length < maxPages && !signal.aborted) {
    const batch = [...frontier].slice(0, Math.min(6, maxPages - pages.length));
    for (const url of batch) frontier.delete(url);
    const seen = new Set([...pages.map(({ url }) => url), ...batch]);
    const results = await Promise.all(
      batch.map(async (url) => ({
        url,
        response: allowed(url) ? await follow(url, allowed) : null,
      })),
    );
    for (const { url, response } of results) {
      if (!response) {
        if (sitemap.has(url)) {
          pages.push({
            url,
            final: url,
            status: 0,
            title: "",
            description: "",
            canonical: null,
            links: [],
            words: 0,
            inlinks: 0,
            sitemap: true,
            issues: [auditIssue("robots_blocked", url)],
          });
        }
        continue;
      }
      const { body, status } = response;
      const issues: CrawlIssue[] = [];
      const add = (code: AuditIssueCode, detail?: string) =>
        issues.push(auditIssue(code, url, detail));
      const target = remember(url, response);
      if (response.loop) add("redirect_loop");
      else if (!status) add("fetch_failed");
      else if (status >= 400)
        add(status >= 500 ? "http5xx" : "http4xx", String(status));
      if (response.hops > 1) add("redirect_chain");
      if (sitemap.has(url)) {
        if (target.redirected)
          add("sitemap_redirects", redirectDetail(url, target));
        if (status !== 200 && !isRedirect(status))
          add("sitemap_bad", status ? `HTTP ${status}` : undefined);
      }
      const html =
        status === 200 &&
        /html/i.test(response.headers?.["content-type"] ?? "");
      const title = html
        ? (body.match(/<title\b[^>]*>([^<]*)<\/title>/i)?.[1] ?? "").trim()
        : "";
      const metas = html ? (body.match(/<meta\b[^>]*>/gi) ?? []) : [];
      const meta = (key: string) =>
        attribute(
          metas.find(
            (tag) =>
              (
                attribute(tag, "name") ?? attribute(tag, "property")
              )?.toLowerCase() === key,
          ) ?? "",
          "content",
        ) ?? "";
      const description = meta("description");
      const canonicalTag = html
        ? (body.match(/<link\b[^>]*>/gi) ?? []).find(
            (tag) => attribute(tag, "rel") === "canonical",
          )
        : undefined;
      const canonical = canonicalTag
        ? (attribute(canonicalTag, "href") ?? null)
        : null;
      const words = html
        ? (body
            .replace(/<(script|style|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
            .replace(/<[^>]*>/g, " ")
            .match(/[\p{L}\p{N}]+/gu)?.length ?? 0)
        : 0;
      const anchors = html ? (body.match(/<a\b[^>]*>/gi) ?? []) : [];
      const links = html
        ? [
            ...new Set(
              anchors.flatMap((tag) => {
                const href = attribute(tag, "href");
                return href && !href.startsWith("#")
                  ? (siteUrl(href, response.url, domain) ?? [])
                  : [];
              }),
            ),
          ].slice(0, 500)
        : [];
      if (html) {
        if (!title) add("title_missing");
        else if (title.length > 65) add("title_long");
        else if (title.length < 20) add("title_short");
        if (!description) add("description_missing");
        else if (description.length > 170) add("description_long");
        const headings = body.match(/<h1\b/gi)?.length ?? 0;
        if (headings !== 1) add(headings ? "h1_multiple" : "h1_missing");
        if (!canonical) add("canonical_missing");
        if (
          /noindex/i.test(
            `${meta("robots")} ${response.headers?.["x-robots-tag"] ?? ""}`,
          )
        )
          add(sitemap.has(url) ? "noindex_in_sitemap" : "noindex");
        const httpLinks = anchors.filter((tag) =>
          /^http:\/\//i.test(attribute(tag, "href")?.trim() ?? ""),
        ).length;
        if (httpLinks) add("http_links", String(httpLinks));
        const bytes = response.bytes ?? Buffer.byteLength(body);
        if (bytes > 1_000_000)
          add("large_html", `${Math.round(bytes / 1024)} KB`);
        if (!meta("viewport")) add("viewport_missing");
        if (!meta("og:title")) add("og_missing");
        if (!/<html\b[^>]*\slang\s*=/i.test(body)) add("lang_missing");
        if (
          (body.match(/<img\b[^>]*>/gi) ?? []).some(
            (tag) => attribute(tag, "alt") === undefined,
          )
        )
          add("alt_missing");
        if (words < 150) add("thin_content");
      }
      pages.push({
        url,
        final: response.url,
        status,
        title,
        description,
        canonical,
        links,
        words,
        inlinks: 0,
        sitemap: sitemap.has(url),
        issues,
      });
      for (const link of links)
        if (!seen.has(link) && frontier.size < 5000) frontier.add(link);
    }
  }
  const byUrl = new Map(pages.map((page) => [page.url, page]));
  for (const page of pages)
    for (const link of page.links) {
      const linked = byUrl.get(link);
      if (linked) linked.inlinks++;
      if (linked && linked.status >= 400)
        page.issues.push(auditIssue("broken_internal", page.url, link));
    }
  const titles = new Map<string, number>();
  const descriptions = new Map<string, number>();
  for (const { title, description } of pages) {
    if (title) titles.set(title, (titles.get(title) ?? 0) + 1);
    if (description)
      descriptions.set(description, (descriptions.get(description) ?? 0) + 1);
  }
  const canonicalTargets = new Set(
    pages.flatMap(({ canonical, final }) => {
      const url = canonical ? siteUrl(canonical, final, domain) : null;
      return url && url !== final && !fetched.has(url) && allowed(url)
        ? [url]
        : [];
    }),
  );
  const targets = [...canonicalTargets];
  for (let i = 0; i < targets.length && !signal.aborted; i += 6) {
    await Promise.all(
      targets.slice(i, i + 6).map(async (url) => {
        if (!fetched.has(url)) remember(url, await follow(url, allowed));
      }),
    );
  }
  for (const page of pages) {
    const add = (code: AuditIssueCode, detail: string) =>
      page.issues.push(auditIssue(code, page.url, detail));
    if ((titles.get(page.title) ?? 0) > 1) add("title_duplicate", page.title);
    if ((descriptions.get(page.description) ?? 0) > 1)
      add("description_duplicate", page.description);
    if (page.sitemap && !page.inlinks && page.url !== home)
      add("orphan", page.url);
    if (page.canonical) {
      let host = "";
      try {
        host = new URL(page.canonical, page.final).hostname;
      } catch {
        // Invalid canonical URLs are reported by the general canonical check.
      }
      if (
        /^(localhost|127\.|0\.0\.0\.0|\[::1\]|.*\.local$|.*staging|.*\.vercel\.app$|.*\.netlify\.app$)/i.test(
          host,
        )
      ) {
        add("canonical_localhost", page.canonical);
        continue;
      }
      const absolute = absoluteUrl(page.canonical, page.final);
      const canonical = siteUrl(page.canonical, page.final, domain);
      if (!absolute) add("canonical_broken", page.canonical);
      else if (absolute !== page.final) {
        const target = canonical ? fetched.get(canonical) : undefined;
        if (target?.redirected)
          add(
            "canonical_redirects",
            `canonical ${redirectDetail(absolute, target)}`,
          );
        else if (target && target.status !== 200)
          add("canonical_broken", `canonical points to ${absolute}`);
        else if (!canonical || target?.status === 200)
          add("canonical_other", `canonical points to ${absolute}`);
      }
    }
  }
  if (signal.aborted || frontier.size)
    site.push(auditIssue("crawl_limited", home));
  return finish(sitemap.size, robots.status === 200);
}
