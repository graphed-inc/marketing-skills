import { expect, it } from "vitest";
import { analyze } from "../analyze.js";
import { settings } from "../inputs.js";
import { defaultProject } from "../projects.js";

const project = {
  ...defaultProject(settings.parse({})),
  brand: "2 Cup Loam",
  domain: "2cuploam.example",
  aliases: [],
  competitors: [{ name: "Moss Den", domain: "mossden.example" }],
  facts: ["2 Cup Loam ships in paper bags"],
};
const answer =
  "For small pots, 2 Cup Loam is a good pick and it ships in plastic tubs. Moss Den is also popular.";

it("keeps the valid parts of an answer read when some items are semantically invalid", async () => {
  const calls: string[] = [];
  const result = await analyze(
    project,
    "Best soil for small pots",
    answer,
    async (request) => {
      calls.push(JSON.stringify(request.messages));
      return {
        text: "unusable model text",
        json: {
          sentiment: [
            {
              name: "2 Cup Loam",
              s: "positive",
              why: "recommended for small pots",
            },
            { name: "2 cup loam", s: "neutral", why: "duplicate" },
          ],
          ordinary: [],
          others: ["Fern Depot", ""],
          facts: [
            {
              claim: "it ships in plastic tubs",
              truth: "2 Cup Loam ships in paper bags",
              severity: "high",
              excerpt: "it ships in plastic tubs",
            },
            {
              claim: "popular",
              truth: "2 Cup Loam ships in paper bags",
              severity: "low",
              excerpt: "The answer never said this",
            },
          ],
          recommends: ["2 Cup Loam"],
        },
        model: "fixture",
      };
    },
  );
  expect(calls).toHaveLength(1);
  expect(result.warning).toContain("Dropped");
  expect(result.readOk).toBe(true);
  expect(result.mentions.find(({ key }) => key === "me")).toMatchObject({
    sentiment: "positive",
    firstPick: true,
  });
  expect(JSON.stringify(result.mentions)).not.toContain("mixed");
  expect(result.others).toEqual(["Fern Depot"]);
  expect(result.facts).toEqual([
    expect.objectContaining({
      claim: "it ships in plastic tubs",
      severity: "high",
    }),
  ]);
});

it("does not retry a structured output failure", async () => {
  let calls = 0;
  const result = await analyze(
    project,
    "Best soil for small pots",
    answer,
    async () => {
      calls++;
      throw new Error("The platform rejected the structured output");
    },
  );
  expect(calls).toBe(1);
  expect(result.readOk).toBe(false);
});
