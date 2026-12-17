import { expect, it } from "vitest";
import { articleLink, scheduleCosts, webUrl } from "../app/utils/sw-data.js";
import { parseMarkdown } from "../app/utils/sw-markdown.js";

it("preserves Markdown headings, list types, emphasis, links and literal code", () => {
  const markdown =
    "## Brew\n### Grind\n\nUse **fresh** beans and *clean* water. Read the [guide](https://example.org/brew).\n\n- Rinse\n- Pour\n\n1. Measure\n\n```js\n<script>literal</script>\n```";
  expect(parseMarkdown(markdown)).toEqual([
    { type: "heading", level: 2, inline: [{ type: "text", text: "Brew" }] },
    { type: "heading", level: 3, inline: [{ type: "text", text: "Grind" }] },
    {
      type: "paragraph",
      inline: [
        { type: "text", text: "Use " },
        { type: "strong", text: "fresh" },
        { type: "text", text: " beans and " },
        { type: "em", text: "clean" },
        { type: "text", text: " water. Read the " },
        { type: "link", text: "guide", href: "https://example.org/brew" },
        { type: "text", text: "." },
      ],
    },
    {
      type: "list",
      ordered: false,
      items: [
        [{ type: "text", text: "Rinse" }],
        [{ type: "text", text: "Pour" }],
      ],
    },
    {
      type: "list",
      ordered: true,
      items: [[{ type: "text", text: "Measure" }]],
    },
    { type: "code", text: "<script>literal</script>" },
  ]);
});

it("keeps untrusted HTML and unsafe links as text", () => {
  const text =
    '<img src=x onerror="alert(1)"> [unsafe](javascript:alert) [data](data:text/plain,hi)';
  expect(parseMarkdown(text)).toEqual([
    {
      type: "paragraph",
      inline: [
        { type: "text", text: '<img src=x onerror="alert(1)"> ' },
        { type: "text", text: "[unsafe](javascript:alert)" },
        { type: "text", text: " " },
        { type: "text", text: "[data](data:text/plain,hi)" },
      ],
    },
  ]);
  expect(webUrl("https://other.example@example.org")).toBeUndefined();
  expect(webUrl("//example.org")).toBeUndefined();
});

it("calculates a 30-day schedule and keeps project and item in the article link", () => {
  expect(scheduleCosts(2, 11.2)).toEqual({ day: 22.4, month: 672 });
  expect(articleLink("draft", "coffee", "item")).toEqual({
    path: "/articles/draft",
    query: { project: "coffee", item: "item" },
  });
});
