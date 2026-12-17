import type { WarehouseValue } from "@graphed/cloud-sdk";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import {
  concepts,
  conceptSchema,
  matrixSchema,
  mapCells,
  parseConcepts,
  type Matrix,
} from "../analysis.js";
import { askJson, replySchema, validateReply, type Ask } from "../model-contract.js";

import { cellBatchSize } from "../budget.js";
import { profileSchema } from "../research.js";
import { modelRequest } from "../workflows/paid-tools.js";
import { brandSchema } from "../workflows/setup.js";
import { namedCellRows } from "./mapping-fixtures.js";
import { checkStructuralSchema } from "./reply-schema.js";

const matrix: Matrix = {
  personas: ["A", "B", "C", "D", "E"],
  needs: [
    ["pain", "A"],
    ["pain", "B"],
    ["pain", "C"],
    ["pain", "D"],
    ["pain", "E"],
  ],
};

function supportedRows(rows: WarehouseValue[][], phrase: string, kind = "voices") {
  return namedCellRows(rows, kind === "voices" ? phrase : undefined);
}

it.each(["voices", "ads"] as const)(
  "repairs only failed %s tags",
  async (kind) => {
    const ask = vi
      .fn<Ask>()
      .mockResolvedValueOnce(supportedRows([
        [0, 1, 2, 3],
        [2, 3, 1, 9],
        [1, 0, 1, 2],
      ], "quote", kind))
      .mockResolvedValueOnce(supportedRows([[0, 3, 1, 2]], "quote", kind));
    await expect(
      mapCells(kind, ["kept quote 0", "kept quote 1", "repair me quote"], matrix, ask),
    ).resolves.toEqual([
      { index: 0, persona: 1, need: 2, weight: 3 },
      { index: 1, persona: 0, need: 1, weight: 2 },
      { index: 2, persona: 3, need: 1, weight: 2 },
    ]);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(ask.mock.calls[1]?.[2]).toMatchObject({
      items: [{ evidence: "repair me quote", invalidTags: supportedRows([[2, 3, 1, 9]], "quote", kind) }],
    });
  },
);

it.each(["voices", "ads"] as const)(
  "continues the %s map after a batch of short tuples and an unusable repair",
  async (kind) => {
    const ask = vi.fn<Ask>()
      .mockResolvedValueOnce([[0], [1, 0]])
      .mockResolvedValueOnce([[0], [1, 0]])
      .mockResolvedValueOnce(
        kind === "voices"
          ? [{ item: 0, persona: 1, need: 2, weight: 3, statesNeed: true, supportingPhrase: "quote" }]
          : [{ item: 0, persona: 1, need: 2, weight: 3 }],
      );
    const warnings: string[] = [];
    await expect(mapCells(
      kind,
      Array.from({ length: cellBatchSize + 1 }, (_, index) => `quote ${index}`),
      matrix,
      ask,
      warnings,
    )).resolves.toEqual([{ index: cellBatchSize, persona: 1, need: 2, weight: 3 }]);
    expect(ask.mock.calls.map(([key]) => key)).toEqual([
      `map-${kind}:0`,
      `map-${kind}:0:rows`,
      `map-${kind}:${cellBatchSize}`,
    ]);
    expect(ask.mock.calls[1]?.[2]).toMatchObject({
      items: [{ evidence: "quote 0" }, { evidence: "quote 1" }],
    });
    expect(warnings).toEqual([
      `map-${kind}:0 dropped 2 items (2 invalid).`,
      `map-${kind}:0 row repair dropped 2 items (2 invalid).`,
      `map-${kind}:0 yielded no usable cell tags.`,
    ]);
  },
);

it.each(["voices", "ads"] as const)(
  "retries a %s batch once when its short tuples reference no items in it",
  async (kind) => {
    const ask = vi.fn<Ask>().mockResolvedValueOnce([[1], [2, 0]]).mockResolvedValueOnce([]);
    const warnings: string[] = [];
    await expect(mapCells(kind, ["quote"], matrix, ask, warnings)).resolves.toEqual([]);
    expect(warnings).toEqual([
      `map-${kind}:0 dropped 2 items (2 out of range).`,
      `map-${kind}:0 yielded no usable cell tags.`,
    ]);
    expect(ask).toHaveBeenCalledTimes(2);
  },
);

it.each(["voices", "ads"] as const)(
  "sends a strict object for every %s cell in the largest batch",
  async (kind) => {
    const ask = vi.fn<Ask>().mockResolvedValue([]);
    await mapCells(kind, Array.from({ length: cellBatchSize }, () => "quote"), matrix, ask);
    const call = ask.mock.calls[0];
    if (!call) throw new Error("Missing mapping request");
    const [key, instructions, data, schema] = call;
    const request = modelRequest("gaps", key, instructions, data, schema);
    expect(request.maxTokens).toBe(kind === "voices" ? 2048 : 1024);
    const properties = {
      item: { type: "integer" },
      persona: { type: "integer" },
      need: { type: "integer" },
      weight: { type: "integer" },
      ...(kind === "voices" && {
        statesNeed: { type: "boolean" },
        supportingPhrase: { anyOf: [{ type: "string" }, { type: "null" }] },
      }),
    };
    expect(checkStructuralSchema(request.schema)).toMatchObject({
      type: "array",
      items: { type: "object", properties, required: Object.keys(properties), additionalProperties: false },
    });
  },
);

it("sends each matrix need as a strict object with a required kind and label", () => {
  expect(checkStructuralSchema(replySchema(matrixSchema))).toMatchObject({
    properties: {
      needs: {
        type: "array",
        items: {
          type: "object",
          properties: {
            kind: { type: "string", enum: ["pain", "outcome"] },
            label: { type: "string" },
          },
          required: ["kind", "label"],
          additionalProperties: false,
        },
      },
    },
  });
});

it("does not repair a provider rejection for invalid structured output", async () => {
  const ask = vi
    .fn<Ask>()
    .mockRejectedValue(new Error("Reply violated the schema"));
  await expect(
    askJson(ask, {
      key: "brand",
      instructions: "Draft a name",
      data: "Brand homepage",
      schema: z.object({ name: z.string() }),
    }),
  ).rejects.toThrow("Reply violated the schema");
  expect(ask).toHaveBeenCalledTimes(1);
});

it("uses a full repair when a failed tag has no usable item index", async () => {
  const ask = vi
    .fn<Ask>()
    .mockResolvedValueOnce(supportedRows([
      [0, 1, 2, 3],
      ["missing", 0, 1, 2],
    ], "quote"))
    .mockResolvedValueOnce(supportedRows([[1, 0, 1, 2]], "quote"));
  await expect(
    mapCells("voices", ["first quote", "second quote"], matrix, ask),
  ).resolves.toEqual([
    { index: 0, persona: 1, need: 2, weight: 3 },
    { index: 1, persona: 0, need: 1, weight: 2 },
  ]);
  expect(ask).toHaveBeenCalledTimes(2);
  expect(ask.mock.calls[1]?.[0]).toBe("map-voices:0:repair");
  expect(ask.mock.calls[1]?.[2]).toMatchObject({
    previousReply: supportedRows([
      [0, 1, 2, 3],
      ["missing", 0, 1, 2],
    ], "quote"),
  });
});

it("keeps the valid tags when the row repair is unusable", async () => {
  const ask = vi
    .fn<Ask>()
    .mockResolvedValueOnce([
      { item: 0, persona: 1, need: 2, weight: 3 },
      { item: 1, persona: 9, need: 9, weight: 9 },
    ])
    .mockRejectedValueOnce(new Error("Reply violated the schema"));
  await expect(
    mapCells("ads", ["kept", "broken"], matrix, ask),
  ).resolves.toEqual([{ index: 0, persona: 1, need: 2, weight: 3 }]);
});

it("keeps valid repaired tags next to invalid ones", async () => {
  const ask = vi
    .fn<Ask>()
    .mockResolvedValueOnce([
      { item: 0, persona: 1, need: 2, weight: 3 },
      { item: 1, persona: 9, need: 9, weight: 9 },
    ])
    .mockResolvedValueOnce([
      { item: 0, persona: 2, need: 2, weight: 2 },
      { item: 0, persona: 9, need: 0, weight: 1 },
    ]);
  await expect(
    mapCells("ads", ["kept", "broken"], matrix, ask),
  ).resolves.toEqual([
    { index: 0, persona: 1, need: 2, weight: 3 },
    { index: 1, persona: 2, need: 2, weight: 2 },
  ]);
});

const concept = {
  title: "Fast",
  format: "Static",
  hook: "Out of time",
  angle: "Speed",
  script: ["Show a typical day"],
  cta: "Try it",
  customerWords: ["Out of time"],
};

it.each([
  {
    key: "brand",
    schema: brandSchema,
    repair: { name: "Acme", category: "Plants", unsupported: ["extra", 4] },
    expected: { name: "Acme", category: "Plants" },
    unusable: { category: "Plants" },
  },
  {
    key: "profile",
    schema: profileSchema,
    repair: {
      category: "Plants",
      personas: ["Renter", "renter", null],
      redditQueries: ["low light ferns", 4, "low light ferns"],
      youtubeQueries: ["repotting", "plant stand reviews", "over the cap"],
      unsupported: true,
    },
    expected: {
      category: "Plants",
      personas: ["Renter"],
      redditQueries: ["low light ferns"],
      youtubeQueries: ["repotting", "plant stand reviews"],
    },
    unusable: { personas: [null], redditQueries: [], youtubeQueries: [] },
  },
  {
    key: "matrix",
    schema: matrixSchema,
    repair: {
      personas: ["Renter", 9, "renter"],
      needs: [
        { kind: "pain", label: "Cost" },
        { kind: "outcome", label: "cost" },
        { kind: "invalid", label: "Speed" },
      ],
      unsupported: true,
    },
    expected: { personas: ["Renter"], needs: [["pain", "Cost"]] },
    unusable: { personas: ["Renter"], needs: [{ kind: "invalid", label: "Cost" }] },
  },
  {
    key: "concepts",
    schema: concepts,
    repair: {
      positioning: "Get time back",
      concepts: [
        { ...concept, script: [...concept.script, null, ...concept.script] },
        { ...concept, angle: "Other" },
        { ...concept, title: "Different" },
        { ...concept, title: "Incomplete", cta: 5 },
        null,
      ],
    },
    expected: { positioning: "Get time back", concepts: [concept] },
    unusable: { positioning: "Get time back", concepts: [null] },
  },
] as const)(
  "filters $key repair replies and warns after one repair",
  async ({ key, schema, repair, expected }) => {
    const ask = vi
      .fn<Ask>()
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce(z.json().parse(repair));
    const warnings: string[] = [];
    const request = {
      key,
      instructions: "Use the evidence",
      data: null,
      schema,
      warnings,
    };
    await expect(askJson(ask, request)).resolves.toEqual(expected);
    expect(warnings.join(" ")).toMatch(/dropped/i);
    expect(ask).toHaveBeenCalledTimes(2);
  },
);

it.each([
  ["brand", brandSchema, { category: "Plants" }],
  [
    "profile",
    profileSchema,
    { personas: [null], redditQueries: [], youtubeQueries: [] },
  ],
  [
    "matrix",
    matrixSchema,
    { personas: ["Renter"], needs: [{ kind: "invalid", label: "Cost" }] },
  ],
  ["concepts", concepts, { positioning: "Get time back", concepts: [null] }],
] as const)(
  "rejects a wholly unusable %s repair with its validation error",
  async (key, schema, unusable) => {
    const value = z.json().parse(unusable);
    const ask = vi
      .fn<Ask>()
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce(value);
    const invalid = schema.safeParse(unusable);
    if (invalid.success) throw new Error("Fixture must fail strict validation");
    await expect(
      askJson(ask, {
        key,
        instructions: "Use the evidence",
        data: null,
        schema,
      }),
    ).rejects.toThrow(invalid.error.message);
    expect(ask).toHaveBeenCalledTimes(2);
  },
);

const wideMatrix: Matrix = {
  personas: Array.from({ length: 6 }, (_, index) => `Persona ${index}`),
  needs: Array.from({ length: 8 }, (_, index) => ["pain", `Need ${index}`]),
};

it("finishes a batch with over-cap and out-of-range cells, then maps the next batch", async () => {
  const ask = vi
    .fn<Ask>()
    .mockResolvedValueOnce(supportedRows([
      [0, 2, 0, 1],
      [0, 2, 1, 3],
      [0, 2, 2, 2],
      [0, 6, 3, 1],
      [4, 1, 5, 2],
      [7, 3, 8, 1],
    ], "quote"))
    // Item 0 of the repair is item 0 again; item 1 is item 7.
    .mockResolvedValueOnce(supportedRows([
      [0, 2, 1, 3],
      [0, 4, 3, 2],
      [1, 3, 7, 1],
    ], "quote"))
    .mockResolvedValueOnce(supportedRows([
      [9, 0, 6, 2],
      [10, 0, 6, 1],
      [2, 5, 4, 1],
    ], "quote"));
  const warnings: string[] = [];
  const matches = await mapCells(
    "voices",
    Array.from({ length: 20 }, (_, i) => `quote ${i}`),
    wideMatrix,
    ask,
    warnings,
  );
  expect(ask.mock.calls.map(([key]) => key)).toEqual([
    "map-voices:0",
    "map-voices:0:rows",
    "map-voices:10",
  ]);
  expect(
    matches.map(({ index, persona, need, weight }) => [index, persona, need, weight]),
  ).toEqual([
    [0, 2, 1, 3],
    [0, 2, 2, 2],
    [0, 4, 3, 2],
    [4, 1, 5, 2],
    [7, 3, 7, 1],
    [19, 0, 6, 2],
    [12, 5, 4, 1],
  ]);
  expect(warnings.join(" ")).toMatch(/out of range/);
  expect(warnings.join(" ")).toMatch(/over cap/);
});

it.each(["voices", "ads"] as const)(
  "filters a mixed %s full repair and warns",
  async (kind) => {
    const ask = vi
      .fn<Ask>()
      .mockResolvedValueOnce(supportedRows([[]], "quote", kind))
      .mockResolvedValueOnce(supportedRows([
        [0, 0, 0, 1],
        [0, 0, 0, 2],
        [0, 0, 1, 1],
        [0, 0, 2, 2],
        [0, 0, 3, 3],
        [2, 1, 1, 1],
        [1, 9, 1, 1],
        [1, 1, 1, "bad"],
      ], "quote", kind));
    const warnings: string[] = [];
    await expect(
      mapCells(kind, ["a quote", "b quote"], matrix, ask, warnings),
    ).resolves.toEqual([
      { index: 0, persona: 0, need: 0, weight: 1 },
      { index: 0, persona: 0, need: 2, weight: 2 },
      { index: 0, persona: 0, need: 3, weight: 3 },
    ]);
    expect(warnings).toEqual([
      `map-${kind}:0 dropped 1 items (1 invalid).`,
      "Matrix cell tags dropped 4 items (1 invalid, 2 out of range, 1 duplicate).",
      "Matrix cell tags dropped 1 items (1 over cap).",
    ]);
    expect(ask).toHaveBeenCalledTimes(2);
  },
);

it.each(["voices", "ads"] as const)(
  "returns an empty %s batch after an unusable full repair",
  async (kind) => {
    const ask = vi
      .fn<Ask>()
      .mockResolvedValueOnce(supportedRows([[]], "quote", kind))
      .mockResolvedValueOnce(supportedRows([[0, 9, 0, 1]], "quote", kind));
    const warnings: string[] = [];
    await expect(mapCells(kind, ["a"], matrix, ask, warnings)).resolves.toEqual([]);
    expect(warnings).toContain(`map-${kind}:0 yielded no usable cell tags.`);
    expect(ask).toHaveBeenCalledTimes(2);
  },
);

it.each(["voices", "ads"] as const)(
  "returns an empty %s batch after an unusable row repair",
  async (kind) => {
    const ask = vi
      .fn<Ask>()
      .mockResolvedValueOnce(supportedRows([[0, 9, 0, 1]], "quote", kind))
      .mockResolvedValueOnce(supportedRows([[0, 9, 0, 1]], "quote", kind));
    const warnings: string[] = [];
    await expect(mapCells(kind, ["a"], matrix, ask, warnings)).resolves.toEqual([]);
    expect(warnings).toContain(`map-${kind}:0 yielded no usable cell tags.`);
    expect(ask).toHaveBeenCalledTimes(2);
  },
);

it("drops an out-of-range item index without a repair call", async () => {
  const ask = vi.fn<Ask>().mockResolvedValueOnce([
    { item: 0, persona: 0, need: 0, weight: 1 },
    { item: 1, persona: 0, need: 0, weight: 1 },
  ]);
  const warnings: string[] = [];
  await expect(mapCells("ads", ["a"], matrix, ask, warnings)).resolves.toEqual([
    { index: 0, persona: 0, need: 0, weight: 1 },
  ]);
  expect(warnings.join(" ")).toMatch(/1.*out of range/);
  expect(ask).toHaveBeenCalledTimes(1);
});

it("keeps grounded concepts and phrases without a repair", async () => {
  const warnings: string[] = [];
  const reply = {
    positioning: "Get time back",
    concepts: [
      { ...concept, customerWords: ["Out of time", "save a million"] },
      {
        ...concept,
        title: "Unsupported",
        angle: "Other",
        hook: "Invented claim",
        customerWords: ["Invented claim"],
      },
      {
        ...concept,
        title: "Also unsupported",
        angle: "Another",
        hook: "Not in the evidence",
        customerWords: ["Not in the evidence"],
      },
    ],
  };
  const ask = vi.fn<Ask>().mockResolvedValue(reply);
  const content = await askJson(ask, {
    key: "concepts",
    instructions: "Use the quotes",
    data: null,
    schema: conceptSchema(["I was out of time again"]),
    warnings,
  });
  expect(
    content.concepts.map(({ title, customerWords }) => ({
      title,
      customerWords,
    })),
  ).toEqual([{ title: "Fast", customerWords: ["Out of time"] }]);
  expect(ask).toHaveBeenCalledTimes(1);
  expect(warnings.join(" ")).toMatch(/dropped.*invalid/i);
  expect(() => parseConcepts(reply, ["Nothing here is quoted"])).toThrow(
    "The concept draft did not ground its hooks in the buyer quotes",
  );
});

it.each(["voices", "ads"] as const)(
  "filters a mixed %s row repair against kept cells and warns",
  async (kind) => {
    const ask = vi
      .fn<Ask>()
      .mockResolvedValueOnce(supportedRows([
        [1, 0, 0, 1],
        [1, 8, 1, 2],
      ], "quote", kind))
      .mockResolvedValueOnce(supportedRows([
        [0, 0, 0, 2],
        [1, 1, 2, 2],
        [0, 1, 2, "bad"],
        [0, 1, 1, 3],
        [0, 1, 2, 2],
        [0, 2, 2, 3],
      ], "quote", kind));
    const warnings: string[] = [];
    await expect(
      mapCells(kind, ["unused quote", "matching quote"], matrix, ask, warnings),
    ).resolves.toEqual([
      { index: 1, persona: 1, need: 1, weight: 3 },
      { index: 1, persona: 1, need: 2, weight: 2 },
      { index: 1, persona: 2, need: 2, weight: 3 },
    ]);
    expect(warnings).toEqual([
      `map-${kind}:0 dropped 1 items (1 out of range).`,
      `map-${kind}:0 row repair dropped 3 items (1 invalid, 1 out of range, 1 duplicate).`,
      `map-${kind}:0 dropped 1 items (1 over cap).`,
    ]);
    expect(ask.mock.calls[1]?.[1]).toContain("items 0..0, personas 0..4, needs 0..4");
    expect(ask.mock.calls.map(([key]) => key)).toEqual([
      `map-${kind}:0`,
      `map-${kind}:0:rows`,
    ]);
  },
);

it("maps lightly normalized excerpts and rejects paraphrases and reordered fragments", async () => {
  const pairs = [
    ["We can’t share recipes—our cooks need logins.", "CAN'T share recipes - our cooks need logins!"],
    ["They call it “quick notes” and it’s handy.", 'call it "Quick notes" and it\'s handy'],
    ["The app saves drafts…\n   but only on a laptop.", "The app saves drafts... but only on a laptop"],
    ["I have to print recipes because flour ruins the tablet at work.", "have to print recipes … flour ruins the tablet"],
    ["We print recipes before every shift.", "We need paper recipes for every shift"],
    ["I have to print recipes because flour ruins the tablet.", "flour ruins the tablet … have to print recipes"],
    ["Our recipes are ready.", "…"],
    ["They call it ‘quick notes’.", "Quick notes"],
    ["I can’t print recipes.", "I can"],
  ];
  const ask = vi.fn<Ask>().mockResolvedValue(pairs.map(([, phrase], item) => ({
    item, persona: 0, need: 0, weight: 2, statesNeed: true, supportingPhrase: phrase,
  })));
  const warnings: string[] = [];
  const matches = await mapCells("voices", pairs.map(([quote]) => quote ?? ""), matrix, ask, warnings);
  expect(matches.map(({ index }) => index)).toEqual([0, 1, 2, 3, 7]);
  expect(warnings).toHaveLength(4);
  expect(ask).toHaveBeenCalledTimes(1);
});

it("reconsiders every voice after the first batch returns only unsupported excerpts", async () => {
  const ask = vi.fn<Ask>()
    .mockResolvedValueOnce([2, 3, 4].map((need) => ({
      item: 0, persona: 2, need, weight: 2, statesNeed: true,
      supportingPhrase: "I want one login for the whole kitchen",
    })))
    .mockResolvedValueOnce([
      ...supportedRows([[0, 2, 2, 2]], "can’t teach every cook a new app"),
      ...supportedRows([[1, 0, 0, 2]], "want a card on the wall"),
    ]);
  const warnings: string[] = [];
  const matches = await mapCells("voices", [
    "I can’t teach every cook a new app.",
    "We want a card on the wall by the oven.",
  ], matrix, ask, warnings);
  expect(matches.map(({ index }) => index)).toEqual([0, 1]);
  expect(ask.mock.calls.map(([key, , , , mode]) => [key, mode])).toEqual([
    ["map-voices:0", undefined],
    ["map-voices:0:empty", "repair"],
  ]);
  expect(warnings).toHaveLength(3);
});

it("retries a bare empty ad reply once and keeps any grounded mappings", async () => {
  const ask = vi.fn<Ask>()
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce(supportedRows([[1, 0, 1, 2]], "", "ads"));
  const warnings: string[] = [];
  await expect(mapCells("ads", ["Unrelated", "Print recipe cards for your kitchen"], matrix, ask, warnings))
    .resolves.toEqual([{ index: 1, persona: 0, need: 1, weight: 2 }]);
  expect(ask).toHaveBeenCalledTimes(2);
  expect(warnings).toEqual([]);
});

it("keeps a concise product description with room for concrete product details", () => {
  const product = "Larder is a recipe binder for small kitchens, with tools to scale a batch, print cards for the wall, swap an ingredient, and share one finished menu with the whole kitchen team.";
  const warnings: string[] = [];
  expect(validateReply({
    category: "Recipe software",
    product,
    alternatives: null,
    exaQuery: null,
    personas: ["Head cooks"],
    redditQueries: ["print recipe cards"],
    youtubeQueries: ["scaling a recipe for a crowd"],
  }, profileSchema, warnings).product).toBe(product);
  expect(warnings).toEqual([]);
});
