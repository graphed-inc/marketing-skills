import { expect, it } from "vitest";
import { groupAuditIssues } from "../audit-issues.js";

it("groups affected URLs by issue and sorts by severity then page count", () => {
  const groups = groupAuditIssues([
    { code: "canonical_redirects", url: "/a", detail: "/a redirects to /a/" },
    { code: "title_missing", url: "/b" },
    { code: "canonical_redirects", url: "/c" },
    { code: "canonical_redirects", url: "/c" },
    { code: "http4xx", url: "/d" },
    { code: "og_missing", url: "/e" },
  ]);
  expect(groups.map(({ code, count }) => [code, count])).toEqual([
    ["http4xx", 1],
    ["canonical_redirects", 2],
    ["title_missing", 1],
    ["og_missing", 1],
  ]);
  expect(groups[1]).toMatchObject({
    label: "Canonical points to a URL that redirects",
    fix: "Use the final URL in the canonical tag, including its trailing slash if required.",
    issues: [{ url: "/a", detail: "/a redirects to /a/" }, { url: "/c" }],
  });
});

it("gives old and unrecognized audit codes a readable label", () => {
  const groups = groupAuditIssues([
    { code: "sitemap_bad", url: "/old" },
    { code: "previous_check", url: "/older" },
  ]);
  expect(groups.map(({ label }) => label)).toEqual([
    "Sitemap URL did not return a direct success",
    "Previous check",
  ]);
});
