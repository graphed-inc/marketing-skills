import { expect, it } from "vitest";
import { crawlSite } from "../crawl.js";

it("records page issues without following a redirect into a robots-disallowed path", async () => {
  const requests: string[] = [];
  const result = await crawlSite("example.com", 8, async (href) => {
    const url = new URL(href);
    requests.push(url.pathname);
    switch (url.pathname) {
      case "/robots.txt":
        return { status: 200, body: "User-agent: *\nDisallow: /private\n" };
      case "/sitemap.xml":
        return {
          status: 200,
          body: "<urlset><url><loc>https://example.com/old</loc></url></urlset>",
        };
      case "/":
        return {
          status: 200,
          headers: { "content-type": "text/html" },
          body: '<html><h1>Example</h1><a href="/old">Old</a></html>',
        };
      case "/old":
        return { status: 302, body: "", headers: { location: "/private" } };
      default:
        return { status: 404, body: "" };
    }
  });
  expect(requests).not.toContain("/private");
  expect(result.issues).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        code: "title_missing",
        url: "https://example.com/",
      }),
      expect.objectContaining({
        code: "sitemap_redirects",
        url: "https://example.com/old",
      }),
    ]),
  );
});

it.each([
  ["title_short", "/", "<title>Example</title>"],
  [
    "canonical_localhost",
    "/",
    '<link rel="canonical" href="http://localhost:3000/">',
  ],
  ["http_links", "/", '<a href="http://example.com/">Insecure</a>'],
  ["large_html", "/", "é".repeat(500_001)],
  ["noindex_in_sitemap", "/", '<meta name="robots" content="noindex, follow">'],
  ["robots_blocked", "/private", ""],
])("reports %s for the affected page", async (code, path, body) => {
  const result = await crawlSite("example.com", 5, async (href) => {
    const url = new URL(href);
    if (url.pathname === "/robots.txt")
      return { status: 200, body: "User-agent: *\nDisallow: /private\n" };
    if (url.pathname === "/sitemap.xml")
      return {
        status: 200,
        body: `<urlset><url><loc>https://example.com${path}</loc></url></urlset>`,
      };
    if (url.pathname === "/")
      return { status: 200, headers: { "content-type": "text/html" }, body };
    expect(url.pathname).not.toBe("/private");
    return { status: 404, body: "" };
  });
  expect(result.issues).toContainEqual(
    expect.objectContaining({ code, url: `https://example.com${path}` }),
  );
});

it.each([true, false])(
  "identifies a redirecting canonical (target in crawl: %s)",
  async (inSitemap) => {
    const requests: string[] = [];
    const result = await crawlSite("example.com", 3, async (href) => {
      const { pathname } = new URL(href);
      requests.push(pathname);
      if (pathname === "/robots.txt") return { status: 200, body: "" };
      if (pathname === "/sitemap.xml")
        return {
          status: 200,
          body: `<urlset><loc>https://example.com/a${inSitemap ? "" : "/"}</loc></urlset>`,
        };
      if (pathname === "/a")
        return { status: 308, body: "", headers: { location: "/a/" } };
      return {
        status: 200,
        headers: { "content-type": "text/html" },
        body: `<title>A page title for ${pathname}</title><link rel="canonical" href="${pathname === "/" ? "/" : "/a"}">`,
      };
    });
    expect(requests.filter((path) => path === "/a")).toHaveLength(1);
    expect(result.issues).toContainEqual({
      code: "canonical_redirects",
      severity: "warning",
      url: `https://example.com/a${inSitemap ? "" : "/"}`,
      detail:
        "canonical https://example.com/a redirects to https://example.com/a/",
    });
    if (inSitemap)
      expect(result.issues).toContainEqual({
        code: "sitemap_redirects",
        severity: "warning",
        url: "https://example.com/a",
        detail: "https://example.com/a redirects to https://example.com/a/",
      });
    expect(result.issues.map(({ code }) => code)).not.toEqual(
      expect.arrayContaining(["canonical_other"]),
    );
    expect(result.issues.map(({ code }) => code)).not.toContain("sitemap_bad");
    expect(result.health).toBe(100);
  },
);

it("reports a canonical pointing to another successful page", async () => {
  const result = await crawlSite("example.com", 1, async (href) => {
    const { pathname } = new URL(href);
    if (pathname === "/robots.txt" || pathname.startsWith("/sitemap"))
      return { status: 404, body: "" };
    return {
      status: 200,
      headers: { "content-type": "text/html" },
      body: '<link rel="canonical" href="/other">',
    };
  });
  expect(result.issues).toContainEqual(
    expect.objectContaining({
      code: "canonical_other",
      url: "https://example.com/",
      detail: "canonical points to https://example.com/other",
    }),
  );
});
