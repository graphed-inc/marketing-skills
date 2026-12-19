import { setupEstimates } from "../budget.js";
import { expect, it, vi } from "vitest";
import { estimate, fitsDailyBudget, runWithinBudget } from "../budget.js";
import { citationReport, rivalPromptWins, score } from "../metrics.js";
import { defaultEngines } from "../inputs.js";

const brand = {
  brand: "North Star",
  domain: "north.example",
  competitors: [{ name: "Copper Kettle", domain: "copperkettle.example" }],
};
const mine = {
  key: "me",
  name: "North Star",
  position: 2,
  sentiment: null,
  why: "",
  firstPick: null,
} as const;
const rival = {
  ...mine,
  key: "copperkettle.example",
  name: "Copper Kettle",
  position: 1,
};
const site = {
  domain: "reviews.example",
  url: "https://reviews.example/",
  title: "",
  position: 1,
};
const a = {
  engine: "chatgpt",
  promptId: "one",
  ok: true,
  branded: false,
  mentions: [mine, rival],
  sources: [],
} as const;
const rows = [
  { ...a, mentions: [mine, rival] },
  {
    ...a,
    mentions: [rival],
    sources: [site, { ...site, url: "https://reviews.example/second" }],
  },
  { ...a, ok: false, mentions: [] },
  { ...a, branded: true, mentions: [mine] },
];

it("uses unbranded successful answers for visibility and tracked mentions for share of voice", () => {
  expect(score(brand, rows)).toEqual([
    expect.objectContaining({
      key: "me",
      visibility: 50,
      sov: 33.3,
      position: 2,
    }),
    expect.objectContaining({
      key: "copperkettle.example",
      visibility: 100,
      sov: 66.7,
      position: 1,
    }),
  ]);
});
it("counts an outreach domain only once per competitor-only answer", () => {
  expect(citationReport(brand, rows)).toMatchObject({
    outreach: [{ domain: "reviews.example", answers: 1, competitorOnly: 1 }],
    urls: [{ answers: 1 }, { answers: 1 }],
  });
});
it("includes estimated AI reads on the five default engines", () => {
  expect(estimate(20, defaultEngines, 200, 25)).toMatchObject({
    perPrompt: 1.2085,
    toolCredits: 20.24,
    aiCredits: 3.93,
    credits: 24.17,
    maxCredits: 25.93,
    aiEstimated: true,
    llmCalls: 100,
    remainingToday: 175,
  });
});
it.each([
  { prompts: 20, billedCredits: 23.34 },
  { prompts: 15, billedCredits: 17.66 },
  { prompts: 12, billedCredits: 14.22 },
])(
  "estimates an uncached check within 15% of billed credits for $prompts prompts",
  ({ prompts, billedCredits }) => {
    const { credits, maxCredits } = estimate(prompts, defaultEngines, 200, 0);

    expect(Math.abs(credits - billedCredits)).toBeLessThanOrEqual(
      billedCredits * 0.15,
    );
    expect(maxCredits).toBeGreaterThanOrEqual(billedCredits);
  },
);
it("excludes unavailable engines from a saved check selection", () => {
  expect(
    estimate(1, ["chatgpt", "perplexity", "claude"], 200, 0),
  ).toMatchObject({
    engines: ["chatgpt"],
    credits: 0.2693,
    maxCredits: 0.2869,
    llmCalls: 1,
  });
});
it("stops before starting another paid prompt when its estimate exceeds remaining credits", async () => {
  const check = vi
    .fn(async () => true)
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(false);
  await expect(
    runWithinBudget(["one", "two", "three"], check, 1),
  ).resolves.toEqual({ processed: 1, skipped: 2 });
  expect(check.mock.calls).toHaveLength(2);
});

it("respects the daily limit to the micro and never submits an unaffordable call", async () => {
  const purchased: number[] = [];
  let spent = 19_000;
  await expect(
    runWithinBudget(
      [700, 300, 1, 100],
      async (micros) => {
        if (!fitsDailyBudget(2, spent, micros)) return false;
        purchased.push(micros);
        spent += micros;
        return true;
      },
      1,
    ),
  ).resolves.toEqual({ processed: 2, skipped: 2 });
  expect(purchased).toEqual([700, 300]);
});

it("starts fixed chunks in input order and drains each chunk before starting the next", async () => {
  const starts: [string, number, number][] = [];
  let inFlight = 0;
  let releaseFirst = () => {};
  const first = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  const run = runWithinBudget(
    ["a", "b", "c", "d", "e"],
    async (item, index) => {
      starts.push([item, index, ++inFlight]);
      if (item === "a") await first;
      await Promise.resolve();
      inFlight--;
      return true;
    },
    2,
  );

  await Promise.resolve();
  await Promise.resolve();
  const beforeRelease = [...starts];
  releaseFirst();
  await expect(run).resolves.toEqual({ processed: 5, skipped: 0 });
  expect(beforeRelease).toEqual([
    ["a", 0, 1],
    ["b", 1, 2],
  ]);
  expect(starts).toEqual([
    ["a", 0, 1],
    ["b", 1, 2],
    ["c", 2, 1],
    ["d", 3, 2],
    ["e", 4, 1],
  ]);
});

it("finishes the budget-stopped chunk and counts declined and unstarted items as skipped", async () => {
  const finished: number[] = [];
  const result = await runWithinBudget(
    [0, 1, 2, 3, 4, 5, 6],
    async (item) => {
      await Promise.resolve();
      finished.push(item);
      return item !== 3 && item !== 4;
    },
    3,
  );

  expect(finished).toEqual([0, 1, 2, 3, 4, 5]);
  expect(result).toEqual({ processed: 4, skipped: 3 });
});

it("ranks prompts by successful unbranded answers that name a rival without the brand", () => {
  const sample = { ...a, promptText: "Which analytics tool fits my store?" };
  expect(
    rivalPromptWins(brand, [
      sample,
      { ...sample, engine: "aio", mentions: [rival] },
      { ...sample, engine: "gemini", mentions: [rival] },
      { ...sample, mentions: [rival], branded: true },
      { ...sample, mentions: [rival], ok: false },
      {
        ...sample,
        promptId: "two",
        promptText: "What tracks repeat purchases?",
        mentions: [rival],
      },
      {
        ...sample,
        promptId: "three",
        mentions: [{ ...rival, key: "untracked" }],
      },
    ]),
  ).toEqual([
    { promptId: "one", promptText: sample.promptText, answers: 2 },
    {
      promptId: "two",
      promptText: "What tracks repeat purchases?",
      answers: 1,
    },
  ]);
});

it("estimates one structured call per planned setup request", () => {
  expect(setupEstimates).toMatchObject({
    brandDraft: { credits: 0.0388, maxCredits: 0.1565, llmCalls: 1 },
    writePrompts: { credits: 0.0816, maxCredits: 0.1796, llmCalls: 4 },
    keywordPrompts: { credits: 30.1276, maxCredits: 30.216, llmCalls: 2 },
  });
});
