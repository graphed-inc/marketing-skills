const severityOrder = ["error", "warning", "notice"] as const;
export type AuditSeverity = (typeof severityOrder)[number];
type IssueDefinition = { severity: AuditSeverity; label: string; fix: string };

const definitions = {
  robots_missing: {
    severity: "notice",
    label: "Robots.txt could not be retrieved",
    fix: "Serve robots.txt at the root if you need to publish crawl rules.",
  },
  robots_blocks_home: {
    severity: "error",
    label: "Robots.txt blocks the home page",
    fix: "Allow crawlers to access the home page if it should appear in search.",
  },
  robots_blocked: {
    severity: "error",
    label: "Robots.txt blocks a sitemap URL",
    fix: "Allow crawling or remove the blocked URL from the sitemap.",
  },
  sitemap_missing: {
    severity: "notice",
    label: "No sitemap URLs were found",
    fix: "Publish an XML sitemap and list its location in robots.txt.",
  },
  sitemap_bad: {
    severity: "error",
    label: "Sitemap URL did not return a direct success",
    fix: "List the final, indexable URL that returns HTTP 200.",
  },
  sitemap_redirects: {
    severity: "warning",
    label: "Sitemap lists a URL that redirects",
    fix: "Use the final URL in the sitemap, including its trailing slash if required.",
  },
  redirect_loop: {
    severity: "error",
    label: "Redirects loop or exceed the crawl limit",
    fix: "Point the redirect directly to a working final URL.",
  },
  redirect_chain: {
    severity: "warning",
    label: "URL takes multiple redirects to resolve",
    fix: "Point links and redirects directly to the final URL.",
  },
  fetch_failed: {
    severity: "error",
    label: "Page could not be fetched",
    fix: "Check that the URL responds reliably over HTTPS.",
  },
  http4xx: {
    severity: "error",
    label: "Page returned an HTTP 4xx error",
    fix: "Restore the page or update references to a working replacement.",
  },
  http5xx: {
    severity: "error",
    label: "Page returned an HTTP 5xx error",
    fix: "Check server logs and restore a successful response.",
  },
  title_missing: {
    severity: "warning",
    label: "Page title is missing",
    fix: "Add a descriptive title tag for the page.",
  },
  title_long: {
    severity: "warning",
    label: "Page title is long",
    fix: "Shorten the title and keep its most useful words first.",
  },
  title_short: {
    severity: "notice",
    label: "Page title is short",
    fix: "Add context if the title does not describe the page clearly.",
  },
  title_duplicate: {
    severity: "warning",
    label: "Pages share the same title",
    fix: "Give distinct pages descriptive, unique titles.",
  },
  description_missing: {
    severity: "warning",
    label: "Meta description is missing",
    fix: "Add a short description specific to the page.",
  },
  description_long: {
    severity: "notice",
    label: "Meta description is long",
    fix: "Summarize the page concisely and put important information first.",
  },
  description_duplicate: {
    severity: "notice",
    label: "Pages share the same meta description",
    fix: "Write a description specific to each distinct page.",
  },
  h1_multiple: {
    severity: "notice",
    label: "Page has multiple H1 headings",
    fix: "Give the page a clear main heading and use subheadings for sections.",
  },
  h1_missing: {
    severity: "warning",
    label: "Page has no H1 heading",
    fix: "Add a main heading that describes the page.",
  },
  canonical_missing: {
    severity: "warning",
    label: "Canonical tag is missing",
    fix: "Add a canonical tag pointing to the preferred URL.",
  },
  canonical_localhost: {
    severity: "error",
    label: "Canonical points to a local or staging site",
    fix: "Set the canonical to the public production URL.",
  },
  canonical_broken: {
    severity: "error",
    label: "Canonical target could not be fetched successfully",
    fix: "Point the canonical to a working, indexable URL.",
  },
  canonical_redirects: {
    severity: "warning",
    label: "Canonical points to a URL that redirects",
    fix: "Use the final URL in the canonical tag, including its trailing slash if required.",
  },
  canonical_other: {
    severity: "notice",
    label: "Canonical points to a different page",
    fix: "Verify the target is the preferred version. Use the page’s own final URL if it should be indexed separately.",
  },
  noindex_in_sitemap: {
    severity: "error",
    label: "Sitemap URL asks search engines not to index it",
    fix: "Remove the noindex directive or remove the URL from the sitemap.",
  },
  noindex: {
    severity: "notice",
    label: "Page asks search engines not to index it",
    fix: "Check that the page is intentionally excluded from search.",
  },
  http_links: {
    severity: "warning",
    label: "Page links to HTTP URLs",
    fix: "Use HTTPS destinations where available.",
  },
  large_html: {
    severity: "warning",
    label: "HTML exceeds 1 MB",
    fix: "Reduce markup and move large inline assets to separate files.",
  },
  viewport_missing: {
    severity: "warning",
    label: "Mobile viewport tag is missing",
    fix: "Set a responsive viewport in the document head.",
  },
  og_missing: {
    severity: "notice",
    label: "Social sharing title is missing",
    fix: "Add an Open Graph title for link previews.",
  },
  lang_missing: {
    severity: "notice",
    label: "HTML language is missing",
    fix: "Set the lang attribute on the html element.",
  },
  alt_missing: {
    severity: "warning",
    label: "Images are missing alternative text",
    fix: "Describe informative images and use empty alt text for decorative images.",
  },
  thin_content: {
    severity: "notice",
    label: "Page has fewer than 150 words",
    fix: "Add useful detail if the current content falls short of what visitors need.",
  },
  broken_internal: {
    severity: "error",
    label: "Page links to a broken internal URL",
    fix: "Repair the destination or replace the link.",
  },
  orphan: {
    severity: "notice",
    label: "No internal links were found to a sitemap URL",
    fix: "Link to the page from relevant pages or site navigation.",
  },
  crawl_limited: {
    severity: "notice",
    label: "The crawl reached its time or page limit",
    fix: "Increase the page limit or run the audit again to check coverage.",
  },
} satisfies Record<string, IssueDefinition>;

export type AuditIssueCode = keyof typeof definitions;
export type AuditIssue = { code: string; url: string; detail?: string };

export function auditIssue(code: AuditIssueCode, url: string, detail?: string) {
  return {
    code,
    url,
    severity: definitions[code].severity,
    ...(detail ? { detail } : {}),
  };
}

export function groupAuditIssues(issues: AuditIssue[]) {
  const groups = new Map<string, AuditIssue[]>();
  for (const issue of issues) {
    const group = groups.get(issue.code) ?? [];
    group.push(issue);
    groups.set(issue.code, group);
  }
  return [...groups]
    .map(([code, rows]) => {
      const definition = Object.hasOwn(definitions, code)
        ? definitions[code as AuditIssueCode]
        : {
            severity: "notice" as const,
            label: code
              .replaceAll(/[-_]/g, " ")
              .replace(/^./, (letter) => letter.toUpperCase()),
            fix: "Review the details for the affected URLs and rerun the audit.",
          };
      return {
        code,
        ...definition,
        count: new Set(rows.map(({ url }) => url)).size,
        issues: [
          ...new Map(
            rows.map((row) => [JSON.stringify([row.url, row.detail]), row]),
          ).values(),
        ],
      };
    })
    .sort(
      (a, b) =>
        severityOrder.indexOf(a.severity) - severityOrder.indexOf(b.severity) ||
        b.count - a.count ||
        a.label.localeCompare(b.label),
    );
}

export const auditHealthBasis = "pages with no errors / crawled pages";
