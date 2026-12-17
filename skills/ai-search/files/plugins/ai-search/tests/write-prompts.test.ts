import { expect, it } from "vitest";
import type { Project } from "../inputs.js";
import {
  morePromptBatches,
  promptBatchSize,
  writePromptsRequest,
} from "../workflows/setup-draft.js";

it("grounds each written buyer prompt in the brand's product, use case and audience", () => {
  const project = {
    brand: "2 Cup Loam",
    domain: "2cuploam.example",
    aliases: ["2CL"],
    about: "Pre-measured potting soil for people with one or two houseplants.",
    topics: ["repotting in a flat", "soil for ferns"],
    competitors: [],
    language: "en",
    location: 2840,
  } satisfies Pick<
    Project,
    | "brand"
    | "domain"
    | "aliases"
    | "about"
    | "topics"
    | "competitors"
    | "language"
    | "location"
  >;
  const request = writePromptsRequest(project, {
    count: 6,
    questions: [],
    previous: ["How much soil does a small pot need?"],
  });
  const system = request.messages.find(
    ({ role }) => role === "system",
  )?.content;
  const user = request.messages.find(({ role }) => role === "user")?.content;
  expect(typeof user === "string" && JSON.parse(user)).toMatchObject({
    about: project.about,
    topics: project.topics,
    previous: ["How much soil does a small pot need?"],
    aliases: ["2CL"],
    domain: "2cuploam.example",
  });
  expect(system).toMatch(
    /ground every prompt.*product, use case and audience.*about.*topics/i,
  );
  expect(system).toMatch(/cover every topic/i);
  expect(system).toMatch(/buyer of this product/i);
  expect(system).toMatch(/avoid generic category prompts/i);
  expect(system).toMatch(
    /exclude the brand, competitors and previous prompts/i,
  );
  expect(request.maxTokens).toBe(512);
});

it("writes unbranded buyer prompts, since branded ones are dropped", () => {
  const request = writePromptsRequest(
    {
      brand: "Moss Den",
      domain: "mossden.example",
      aliases: [],
      about: "Plant stands for shady rooms.",
      topics: ["shady rooms"],
      competitors: [],
      language: "en",
      location: 2840,
    },
    { count: 6, questions: [], previous: [] },
  );
  const system = request.messages.find(
    ({ role }) => role === "system",
  )?.content;
  expect(system).toMatch(/never name the brand, its aliases or its domain/i);
  expect(system).toMatch(/before they know the brand/i);
});

it("asks for spare prompts and writes one extra batch when filtering leaves it short", () => {
  expect(promptBatchSize(6)).toBe(8);
  expect(promptBatchSize(1)).toBe(3);
  // One planned batch for six prompts; every prompt in it named the brand.
  expect(
    morePromptBatches({ batch: 1, planned: 1, written: 0, count: 6 }),
  ).toBe(true);
  expect(
    morePromptBatches({ batch: 2, planned: 1, written: 0, count: 6 }),
  ).toBe(false);
  expect(
    morePromptBatches({ batch: 1, planned: 2, written: 6, count: 6 }),
  ).toBe(false);
  expect(
    morePromptBatches({ batch: 0, planned: 1, written: 0, count: 6 }),
  ).toBe(true);
});
