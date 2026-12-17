import { expect, it } from "vitest";
import { markdownToHtml } from "../markdown.js";

it("keeps the heading levels of the reviewed draft", () => {
  expect(
    markdownToHtml(
      "Intro.\n\n## Choose a pot\n\nGo one size up.\n\n### Check the roots\n\nTrim dry ends.\n\n#### Tight roots",
    ),
  ).toBe(
    [
      "<p>Intro.</p>",
      "<h2>Choose a pot</h2>",
      "<p>Go one size up.</p>",
      "<h3>Check the roots</h3>",
      "<p>Trim dry ends.</p>",
      "<h4>Tight roots</h4>",
    ].join("\n"),
  );
});

it("leaves the page's only h1 to the post title", () => {
  expect(markdownToHtml("# Choose a pot")).toBe("<h2>Choose a pot</h2>");
});
