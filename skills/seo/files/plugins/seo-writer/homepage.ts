import type { PublicFetchResult } from "@graphed/cloud-sdk";

type PageResponse = Pick<PublicFetchResult, "status" | "body"> &
  Partial<Pick<PublicFetchResult, "headers">>;
export type FetchPage = (url: string) => Promise<PageResponse>;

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

/** Reads the homepage as plain text, following up to three same-site redirects. */
export async function homepageText(domain: string, fetchPage: FetchPage) {
  let url = `https://${domain}/`;
  try {
    for (let hop = 0; hop < 4; hop++) {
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
          .slice(0, 8000);
      const location = response.headers?.location;
      if (response.status < 300 || response.status >= 400 || !location) break;
      const next = siteUrl(location, url, domain);
      if (!next || url === next) break;
      url = next;
    }
  } catch {
    // The caller falls back to a scrape or to manual entry.
  }
  return "";
}
