import { AsyncLocalStorage } from "node:async_hooks";
import type { AppSql, StepContext, tools } from "@graphed/cloud-sdk";
import { drizzle } from "drizzle-orm/pg-proxy";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { namedCellRows } from "./mapping-fixtures.js";
import { checkStructuralSchema } from "./reply-schema.js";
import { mapCells, type Matrix } from "../analysis.js";
import { cellDetail, gapMatrix, matrixCells } from "../gaps.js";
import { settings, type Settings } from "../inputs.js";
import { replySchema, type Ask } from "../model-contract.js";
import { initialSetup } from "../setup.js";
import type { ResearchSnapshot } from "../tables.js";
import { runConcepts } from "../workflows/research.js";

const sixByEight: Matrix = {
  personas: Array.from({ length: 6 }, (_, index) => `Persona ${index}`),
  needs: Array.from({ length: 8 }, (_, index) => ["pain", `Need ${index}`]),
};

function storedResearch(runId: string, domain: string, snapshot: ResearchSnapshot) {
  const cells = new Map<string, { evidence: string; drafts: string }>();
  let matrix: string | undefined;
  return (query: string, params: z.output<ReturnType<typeof z.json>>[]) => {
    if (query.startsWith('insert into "ad-spy"."research_cell_projections"')) {
      for (let offset = 0; offset < params.length; offset += 5) {
        const [, persona, need, evidence, drafts] = params.slice(offset, offset + 5);
        const key = `${persona}:${need}`;
        if (!cells.has(key)) cells.set(key, {
          evidence: z.string().parse(evidence), drafts: z.string().parse(drafts),
        });
      }
      return { rows: [] };
    }
    if (query.startsWith('update "ad-spy"."research_cell_projections"')) {
      const [drafts, , persona, need] = params;
      const cell = cells.get(`${persona}:${need}`);
      if (cell) cell.drafts = z.string().parse(drafts);
      return { rows: [] };
    }
    if (query.startsWith('insert into "ad-spy"."research_projections"')) {
      matrix = z.string().parse(params[1]);
      return { rows: [] };
    }
    if (query.includes('from "ad-spy"."research_cell_projections"')) {
      const [, persona, need] = params;
      const cell = cells.get(`${persona}:${need}`);
      return { rows: cell ? [[cell.evidence]] : [] };
    }
    if (query.includes('from "ad-spy"."research_projections"'))
      return { rows: matrix ? [[runId]] : [] };
    if (!query.includes('from "ad-spy"."research"')) return undefined;
    if (query.includes('left join "ad-spy"."research_cell_projections"')) {
      const [persona, need] = params;
      const cell = cells.get(`${persona}:${need}`);
      return { rows: [[runId, matrix ? runId : null, cell?.evidence ?? null, cell?.drafts ?? null]] };
    }
    if (query.includes('left join "ad-spy"."research_projections"'))
      return { rows: [[runId, matrix ?? null]] };
    return { rows: [[runId, domain, "2026-12-13", JSON.stringify(snapshot)]] };
  };
}

it("keeps each item's strongest three cells, in reply order when tied, without a repair", async () => {
  const ask = vi.fn<Ask>().mockResolvedValue(namedCellRows([
    [0, 0, 0, 1],
    [0, 0, 1, 2],
    [0, 0, 2, 2],
    [0, 0, 3, 1],
    [0, 0, 5, 2],
    [0, 0, 7, 2],
    [3, 5, 4, 1],
    [3, 5, 5, 1],
    [3, 5, 6, 1],
    [3, 5, 7, 1],
  ], "Comment"));
  const warnings: string[] = [];
  const matches = await mapCells(
    "voices",
    Array.from({ length: 10 }, (_, index) => `Comment ${index}`),
    sixByEight,
    ask,
    warnings,
  );
  expect(ask).toHaveBeenCalledTimes(1);
  expect(ask.mock.calls[0]?.[1]).toContain(
    "items 0..9, personas 0..5, needs 0..7",
  );
  expect(ask.mock.calls[0]?.[1]).toContain("at most 3 cells per item");
  expect(ask.mock.calls[0]?.[1]).toContain(
    "Map only if the quote itself states the need, even in other words. A shared topic is insufficient.",
  );
  expect(matches.map(({ index, need }) => [index, need])).toEqual([
    [0, 1], [0, 2], [0, 5], [3, 4], [3, 5], [3, 6],
  ]);
  expect(warnings).toEqual(["map-voices:0 dropped 4 items (4 over cap)."]);
});

it("scores only the voices whose quotes support their mapped needs", async () => {
  const matrix: Matrix = {
    personas: ["renters", "office managers"],
    needs: [["pain", "leaves turn brown in winter"], ["outcome", "plants that suit a dark room"]],
  };
  // The reply claims a phrase the first quote does not contain. The next two
  // quotes share the topic without stating the need.
  const voices = [
    { persona: 1, need: 0, text: "Which shelf did you use in the video?" },
    { persona: 0, need: 1, text: "My dark room is now a nursery, so the plants had to move out." },
    { persona: 1, need: 1, text: "We put three ferns by the front desk." },
    { persona: 0, need: 0, text: "Every December the leaves go brown at the tips." },
  ];
  const supportedVoice = 3;
  const replies = [
    { item: 0, persona: 1, need: 0, weight: 2, statesNeed: true, supportingPhrase: "leaves turn brown" },
    { item: 1, persona: 0, need: 1, weight: 2, statesNeed: false, supportingPhrase: "dark room" },
    { item: 2, persona: 1, need: 1, weight: 1, statesNeed: false, supportingPhrase: null },
    { item: 3, persona: 0, need: 0, weight: 3, statesNeed: true, supportingPhrase: "leaves go brown at the tips" },
  ];
  const ask = vi.fn<Ask>().mockResolvedValue(replies);
  const warnings: string[] = [];
  const voiceTags = await mapCells(
    "voices", voices.map(({ text }) => text), matrix, ask, warnings,
  );
  expect(voiceTags.map(({ index }) => index)).toEqual([supportedVoice]);
  expect(warnings.join(" ")).toContain("supporting phrase");
  expect(ask).toHaveBeenCalledTimes(1);
  const schema = ask.mock.calls[0]?.[3];
  if (!schema) throw new Error("Expected a mapping reply schema");
  expect(checkStructuralSchema(replySchema(schema))).toMatchObject({
    type: "array",
    items: {
      type: "object",
      properties: {
        statesNeed: { type: "boolean" },
        supportingPhrase: { anyOf: [{ type: "string" }, { type: "null" }] },
      },
    },
  });
  const cells = matrixCells({
    matrix, voiceTags, warnings, adIds: [], adTags: [],
    profile: { category: "Houseplants", personas: [], redditQueries: [], youtubeQueries: [] },
    voices: voices.map(({ text }) => ({
      text, title: null, source: "youtube", score: 1, url: "https://www.youtube.com/",
    })),
  });
  for (const [index, { persona, need }] of voices.entries()) {
    const supported = index === supportedVoice ? 1 : 0;
    expect(cells.find((cell) => cell.persona === persona && cell.need === need))
      .toMatchObject({ voices: supported, weight: supported * 3, demand: supported, score: supported });
  }
});

const creative = z.object({
  format: z.string(),
  title: z.string(),
  hook: z.string(),
  angle: z.string(),
  script: z.array(z.string()),
  cta: z.string(),
});

const gap = {
  runId: "research-1",
  category: "houseplants",
  personas: ["office managers", "renters", "gift buyers"],
  needs: [
    ["pain", "repotting makes a mess"],
    ["pain", "no time to water"],
    ["outcome", "plants that suit a dark room"],
  ],
  cell: { persona: 1, need: 2 },
} satisfies Matrix & { runId: string; category: string; cell: { persona: number; need: number } };

// Only the first quote states the need. The last is longer than a prompt allows.
const darkRoom = "My flat faces a wall, so I need something that grows without sun.";
const repotting = "I repot on the balcony and sweep up after.";
const ladder = `The ladder shelf came with two spare screws. ${"Each step holds one pot and folds flat against the wall. ".repeat(5)}`.trim();

const positioning = "Fernhouse grows plants for rooms with little light.";
// Each concept copies a whole quote, as replies did before they cited quote IDs.
const concepts = [
  {
    format: "text",
    title: "The North Window",
    hook: "Does your flat face a wall?",
    angle: "A plant for the darkest corner.",
    script: ["Show a dim corner.", "Fernhouse sends a plant that grows there."],
    cta: "Pick a plant",
    customerWords: [darkRoom],
  },
  {
    format: "text",
    title: "Shelf Life",
    hook: "One shelf, five plants, no lamp.",
    angle: "Fill a shelf away from the window.",
    script: ["Show an empty shelf.", "Fill it with plants from Fernhouse."],
    cta: "Build a shelf",
    customerWords: [ladder],
  },
  {
    format: "text",
    title: "Moving Day",
    hook: "The new place has tiny windows.",
    angle: "A housewarming gift that lasts.",
    script: ["Show moving boxes.", "Unpack a Fernhouse plant last."],
    cta: "Send a gift",
    customerWords: [repotting],
  },
];

it.each(["legacy", "mixed", "strict", "unusable"] as const)(
  "drafts concepts only from quotes that support the selected gap (%s reply)",
  async (variant) => {
    const config = settings.parse({
      brand: { name: "Fernhouse", domain: "fernhouse.example" },
    });
    const setup = initialSetup(config);
    setup.values.category = "Indoor plants";
    const cell = { runId: gap.runId, ...gap.cell };
    const quotes = [ladder, repotting, darkRoom];
    const titles = ["Shelf Review", "Balcony Tour", "Plants For Dark Rooms"];
    const snapshot = {
      profile: {
        category: gap.category,
        product: "Potted plants with 40 g of plant food per pot and bark chips",
        alternatives: ["silk plants", "dried flowers"],
        personas: [],
        redditQueries: [],
        youtubeQueries: [],
      },
      matrix: { personas: gap.personas, needs: gap.needs },
      voices: quotes.map((text, index) => ({
        text,
        title: titles[index] ?? null,
        source: "youtube",
        score: 1,
        url: "https://www.youtube.com/watch?v=example",
      })),
      voiceTags: quotes.map((_, index) => ({
        index,
        persona: cell.persona,
        need: cell.need,
        weight: index === 0 ? 1 : 2,
      })),
      adIds: [],
      adTags: [],
      warnings: [],
    } satisfies ResearchSnapshot;
    let saved = "";
    let researchDb = storedResearch(cell.runId, config.brand.domain, snapshot);
    const db = drizzle(async (query, params) => {
      const researchRows = researchDb(query, z.array(z.json()).parse(params));
      if (researchRows) return researchRows;
      if (query.includes('from "ad-spy"."setup"'))
        return {
          rows: query.startsWith('select "config"')
            ? [[null]]
            : [["install", 1, JSON.stringify(setup), null, null]],
        };
      if (query.startsWith('insert into "ad-spy"."concepts"'))
        saved = z.string().parse(params[4]);
      if (query.includes('from "ad-spy"."concepts"') && saved)
        return { rows: [["concept-run", cell.runId, cell.persona, cell.need, "2026-12-13", saved]] };
      if (
        query.startsWith('insert into "ad-spy"."runs"') ||
        query.startsWith('update "ad-spy"."tool_calls"')
      )
        return { rows: [["written"]] };
      return { rows: [] };
    });
    const claims = variant === "strict"
      ? ["only $3 per pot", "half the price of competitors", "Clay pebbles"]
      : ["40g of plant food per pot", "60 g of plant food per pot", "Clay pebbles"];
    const revised = concepts.map((concept, index) => ({
      ...creative.parse(concept),
      claim: claims[index],
    }));
    const withQuotes = (ids: number[][]) =>
      revised.map((draft, index) => ({
        ...draft,
        claim: draft.claim ?? "",
        quoteIds: ids[index] ?? [],
      }));
    const first = {
      positioning,
      supportingQuoteIds: variant === "strict" ? [2] : [2, 90, 2],
      concepts:
        variant === "legacy"
          ? concepts
          : variant === "strict"
            ? withQuotes([[2, 0], [0, 2], [1]])
            : withQuotes([[2, 0, 90, 91], [0, 2], [1]]),
    };
    const repair = {
      positioning,
      supportingQuoteIds: [2],
      concepts: variant === "unusable" ? withQuotes([[0], [1], [90]]) : withQuotes([[2], [2], [2]]),
    };
    const llm = vi
      .fn<typeof tools.llm>()
      .mockResolvedValueOnce({
        text: "raw output",
        json: variant === "unusable" ? { positioning, concepts } : first,
        model: "openai/gpt-4o-mini",
        run: "initial",
        billedMicros: 393,
      })
      .mockResolvedValueOnce({
        text: "raw output",
        json: repair,
        model: "openai/gpt-4o-mini",
        run: "repair",
        billedMicros: 442,
      });
    const storage = Reflect.get(
      globalThis,
      Symbol.for("WORKFLOW_STEP_CONTEXT_STORAGE"),
    );
    if (!(storage instanceof AsyncLocalStorage))
      throw new Error("Missing workflow step storage");
    const sql: AppSql = async () => [];
    const globals = Object.entries({
      context: (
        callback: (
          ctx: Pick<
            StepContext<Settings>,
            "db" | "sql" | "settings" | "log"
          > & { tools: { llm: typeof llm } },
        ) => Promise<object>,
      ) =>
        callback({
          db,
          sql,
          settings: config,
          tools: { llm },
          log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
        }),
      progress: async () => {},
    }).map(([name, value]) => ({
      key: Symbol.for(`graphed.workflow.${name}`),
      value,
    }));
    const previous = globals.map(({ key }) => Reflect.get(globalThis, key));
    try {
      for (const { key, value } of globals) Reflect.set(globalThis, key, value);
      const result = await storage.run(
        { workflowMetadata: { workflowRunId: "concept-run" } },
        () => runConcepts({ ...cell, confirmed: true }),
      );
      const keepsFirst = variant === "mixed" || variant === "strict";
      const expected = variant === "unusable" ? [] : keepsFirst ? [2, 2] : [2, 2, 2];
      const weakEvidence = "Weak evidence: 1 of 3 reviewed buyer quotes supports this need.";
      expect(result.concepts).toMatchObject(expected.map((id) => ({ quoteIds: [id] })));
      expect(result).toMatchObject({ supportingQuoteIds: [2], weakEvidence });
      expect(llm).toHaveBeenCalledTimes(keepsFirst ? 1 : 2);
      for (const [request] of llm.mock.calls) {
        const schema = checkStructuralSchema(request.schema);
        expect(schema.properties).toMatchObject({
          supportingQuoteIds: { type: "array", items: { type: "integer" } },
          concepts: {
            items: { properties: { quoteIds: { items: { type: "integer" } } } },
          },
        });
        const payload = z
          .object({
            quotes: z.array(z.object({ id: z.number(), text: z.string() })),
          })
          .parse(JSON.parse(z.string().parse(request.messages[1]?.content)));
        expect(payload.quotes).toEqual([
          { id: 1, text: repotting },
          { id: 2, text: darkRoom },
          { id: 0, text: ladder.slice(0, 280) },
        ]);
        expect(JSON.stringify(request.messages)).toContain(snapshot.profile.product);
        expect(JSON.stringify(request.messages)).toContain("supportingQuoteIds");
      }
      if (variant === "strict") {
        expect(result.concepts).toMatchObject([
          { claim: null, verify: true },
          { claim: null, verify: true },
        ]);
        expect(result.warnings).toEqual(expect.arrayContaining([
          "Removed unsupported claim: only $3 per pot",
          "Removed unsupported claim: half the price of competitors",
        ]));
      }
      if (variant === "legacy") {
        expect(result.warnings.join(" ")).toMatch(/quoteIds/i);
        expect(result.concepts).toMatchObject(claims.map((claim, index) => ({
          claim: index === 1 ? null : claim,
          // The ad text still states a removed claim.
          verify: index > 0,
        })));
        expect(result.warnings.filter((warning) => warning.includes("verify"))).toHaveLength(1);
      }
      if (variant === "mixed")
        expect(result.warnings.join(" ")).toMatch(/quote IDs.*dropped.*3/i);
      if (keepsFirst)
        expect(result.warnings.join(" ")).toMatch(/Concept “Moving Day” dropped.*renters.*plants that suit a dark room/i);
      if (variant === "unusable")
        expect(result.warnings.join(" ")).toMatch(/Concept “Moving Day” dropped after repair/i);

      expect(saved).not.toContain("customerWords");
      const detail = await cellDetail(db, config.brand.domain, cell);
      expect(detail).toMatchObject({ weakEvidence });
      expect(detail?.concepts.flatMap(({ content }) => content.concepts)).toMatchObject(
        expected.map((id, index) => ({
          quoteIds: [id],
          customerWords: [darkRoom],
          verify: variant === "strict" || index > 0,
        })),
      );
      saved = JSON.stringify({ positioning, concepts });
      researchDb = storedResearch(cell.runId, config.brand.domain, snapshot);
      const oldDetail = await cellDetail(db, config.brand.domain, cell);
      expect(oldDetail?.concepts[0]?.content.concepts.map(({ customerWords }) => customerWords))
        .toEqual([[darkRoom], [ladder], [repotting]]);
    } finally {
      globals.forEach(({ key }, index) =>
        Reflect.set(globalThis, key, previous[index]),
      );
    }
  },
);

it.each(["voices", "ads"] as const)(
  "offsets %s matches by batch and counts each mapped item once",
  async (kind) => {
    const phrase = kind === "voices" ? "voices" : undefined;
    const ask = vi.fn<Ask>()
      .mockResolvedValueOnce(namedCellRows([[1, 0, 0, 2], [1, 4, 3, 1], [8, 2, 2, 1]], phrase))
      .mockResolvedValueOnce(namedCellRows([[1, 0, 0, 3]], phrase))
      .mockResolvedValueOnce(namedCellRows([[0, 5, 7, 1], [4, 1, 6, 2], [4, 1, 7, 2]], phrase));
    const available = Array.from({ length: 25 }, (_, index) => `${kind} ${index}`);
    const matches = await mapCells(kind, available, sixByEight, ask);
    expect(ask).toHaveBeenCalledTimes(3);
    expect([...new Set(matches.map(({ index }) => index))]).toEqual([1, 8, 11, 20, 24]);
  },
);

it("exports the eight highest-weight mapped voices with bounded text and stored titles", async () => {
  const longText = "A long quote about dark rooms. ".repeat(20);
  const snapshot: ResearchSnapshot = {
    profile: { category: gap.category, personas: [], redditQueries: [], youtubeQueries: [] },
    matrix: { personas: gap.personas, needs: gap.needs },
    voices: Array.from({ length: 10 }, (_, index) => ({
      text: index === 9 ? longText : `Quote ${index}`,
      title: index === 9 ? "Plants For Dark Rooms" : null,
      source: "youtube",
      score: 1,
      url: "https://www.youtube.com/watch?v=example",
    })),
    voiceTags: Array.from({ length: 10 }, (_, index) => ({
      index,
      persona: gap.cell.persona,
      need: gap.cell.need,
      weight: index === 9 ? 3 : 1,
    })),
    adIds: [],
    adTags: [],
    warnings: [],
  };
  const researchDb = storedResearch(gap.runId, "fernhouse.example", snapshot);
  const db = drizzle(async (query, params) =>
    researchDb(query, z.array(z.json()).parse(params)) ?? { rows: [] },
  );
  const result = await gapMatrix(db, "fernhouse.example", gap.runId);
  const cell = result?.cells.find(
    ({ persona, need }) => persona === gap.cell.persona && need === gap.cell.need,
  );
  expect(cell).toMatchObject({
    voices: 10,
    mappedVoices: [
      { id: 9, text: longText.slice(0, 280), title: "Plants For Dark Rooms" },
      ...Array.from({ length: 7 }, (_, id) => ({ id, text: `Quote ${id}`, title: null })),
    ],
  });
  expect(result?.gaps).toEqual([cell]);
  expect(result?.cells[0]).toMatchObject({ voices: 0, mappedVoices: [] });
});
