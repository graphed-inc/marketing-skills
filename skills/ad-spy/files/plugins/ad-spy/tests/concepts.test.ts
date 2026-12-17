import { expect, it, vi } from "vitest";
import { draftConcepts } from "../analysis.js";
import type { Ask } from "../model-contract.js";

const context: Parameters<typeof draftConcepts>[0] = {
  brand: { name: "Fernhouse", domain: "fernhouse.example" },
  category: "Houseplants",
  product: "Low-light potted ferns in a 12cm pot",
  alternatives: [],
  persona: "renters",
  need: ["outcome", "grow without sun"],
  quotes: [
    { id: 0, text: "My flat faces a wall." },
    { id: 1, text: "The lamp was on all night." },
  ],
  competitors: [],
};
const concept = (title: string, hook: string, claim: string | null = null) => ({
  title,
  format: "creator video",
  hook,
  angle: `${title} angle`,
  script: ["Show the room."],
  cta: "Try it",
  claim,
  quoteIds: [0],
});
const reply = (supportingQuoteIds: number[], concepts: ReturnType<typeof concept>[]) => ({
  positioning: "Plants for rooms with no sun.",
  supportingQuoteIds,
  concepts,
});

it("accepts an answer that no quote supports the need without paying again", async () => {
  const ask = vi.fn<Ask>().mockResolvedValue(reply([], []));
  const draft = await draftConcepts(context, ask, []);
  expect(draft).toMatchObject({ supportingQuoteIds: [], concepts: [] });
  expect(draft.weakEvidence).toContain("0 of 2");
  expect(ask).toHaveBeenCalledTimes(1);
});

it("still repairs a reply that has support but no usable concept", async () => {
  const good = [1, 2, 3].map((n) => concept(`Ad ${n}`, "Potted ferns for a dark flat."));
  const ask = vi
    .fn<Ask>()
    .mockResolvedValueOnce(reply([0], []))
    .mockResolvedValueOnce(reply([0], good));
  expect((await draftConcepts(context, ask, [])).concepts).toHaveLength(3);
  expect(ask).toHaveBeenCalledTimes(2);
});

it("keeps concepts that name the product but not the brand or category", async () => {
  const ask = vi.fn<Ask>().mockResolvedValue(
    reply([0], [
      concept("Facing a wall", "Potted ferns for a dark flat."),
      concept("No lamp", "Potted ferns that skip the lamp."),
      concept("Empty corner", "Fill it with potted ferns."),
    ]),
  );
  expect((await draftConcepts(context, ask, [])).concepts).toHaveLength(3);
  expect(ask).toHaveBeenCalledTimes(1);
});

it("still drops concepts about something the brand does not sell", async () => {
  const ask = vi
    .fn<Ask>()
    .mockResolvedValue(reply([0], [concept("Lamps", "A desk lamp with a clip.")]));
  expect((await draftConcepts(context, ask, [])).concepts).toEqual([]);
});
