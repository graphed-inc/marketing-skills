import type { WarehouseValue } from "@graphed/cloud-sdk";
import { expect, it } from "vitest";
import { collectVoices, parseProfile } from "../research.js";
import { toolIds } from "../sources.js";

it("collects fixture buyer voices, skips moderation and deduplicates comments and source lookups", async () => {
  const calls: string[] = [];
  const plan = parseProfile({
    category: "Ad reporting",
    personas: ["Agency teams"],
    redditQueries: ["weekly reports", "client reports"],
    youtubeQueries: ["reporting tool reviews"],
    product: null,
    alternatives: null,
    exaQuery: null,
  });
  const { voices, warnings } = await collectVoices(
    plan,
    false,
    async (tool, input): Promise<WarehouseValue> => {
      calls.push(tool);
      if (tool === toolIds.reddit)
        return {
          posts: [
            {
              permalink: "/r/agency/comments/first/reporting/",
              title: "Reporting time",
            },
          ],
        };
      if (tool === toolIds.redditComments) {
        expect(input.url).toBe(
          "https://www.reddit.com/r/agency/comments/first/reporting/",
        );
        return {
          comments: [
            {
              author: "AutoModerator",
              body: "Ignore this automated announcement",
              score: 1000,
            },
            {
              author: "buyer",
              body: "I spend Mondays updating a spreadsheet.",
              score: 12,
              replies: [
                {
                  body: "Half my week goes into checking attribution.",
                  score: 1,
                },
                { body: "I spend Mondays updating a spreadsheet.", score: 1 },
              ],
            },
          ],
        };
      }
      if (tool === toolIds.youtube) expect(input.type).toBe("videos");
      if (tool === toolIds.youtube)
        return {
          videos: [
            { url: "https://youtu.be/abcdefg?t=2", title: "Tool review" },
          ],
        };
      if (tool === toolIds.youtubeComments) {
        expect(input.url).toBe("https://www.youtube.com/watch?v=abcdefg");
        return {
          comments: [
            {
              content: "My clients ask for spend every morning.",
              engagement: { likes: 7 },
            },
          ],
        };
      }
      throw new Error("Unexpected fixture tool");
    },
  );
  expect(calls).toEqual([
    toolIds.reddit,
    toolIds.redditComments,
    toolIds.reddit,
    toolIds.youtube,
    toolIds.youtubeComments,
  ]);
  expect(warnings).toEqual([]);
  expect(
    voices.map(({ text, source, score }) => ({ text, source, score })),
  ).toEqual([
    {
      text: "I spend Mondays updating a spreadsheet.",
      source: "reddit",
      score: 12,
    },
    {
      text: "Half my week goes into checking attribution.",
      source: "reddit",
      score: 1,
    },
    {
      text: "My clients ask for spend every morning.",
      source: "youtube",
      score: 7,
    },
  ]);
});
