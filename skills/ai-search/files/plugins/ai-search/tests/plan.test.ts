import type { AppSql, AppTools, SqlParam, SqlRow } from "@graphed/cloud-sdk";
import { expect, it, vi } from "vitest";
import { settings, type Engine } from "../inputs.js";
import plan from "../queries/plan.js";

const rivals = [
  { name: "Rival One", domain: "one.example" },
  { name: "Rival Two", domain: "two.example" },
];
const runId = "new-check";
const wide = "Best pots for small balconies";
const narrow = "How to repot a fern?";
const sample = (promptId: string, promptText: string, engine: Engine) => ({
  projectId: "default",
  runId,
  promptId,
  promptText,
  engine,
  branded: false,
  capturedAt: "2026-12-12T00:00:00Z",
  data: JSON.stringify({
    ok: true,
    mentions: rivals.map(({ domain: key, name }, index) => ({
      key,
      name,
      position: index + 1,
    })),
    sources: ["potguides.example", "one.example", "brand.example"].map(
      (domain) => ({
        domain,
        url: `https://${domain}/pots`,
        title: "Pots",
      }),
    ),
    facts: [],
    others: [],
  }),
});
const samples = [
  sample("wide", wide, "chatgpt"),
  sample("wide", wide, "gemini"),
  sample("wide", wide, "copilot"),
  sample("narrow", narrow, "chatgpt"),
];

function fixture({
  site = null,
  hasCheck = true,
  finished = true,
  answers = samples,
}: {
  site?: string | null;
  hasCheck?: boolean;
  finished?: boolean;
  answers?: typeof samples;
} = {}) {
  const sql: AppSql = async <Row extends SqlRow>(
    statement: TemplateStringsArray,
    ...values: SqlParam[]
  ) => {
    const query = statement.join("?");
    expect(query.trimStart()).toMatch(/^SELECT\b/i);
    let rows: SqlRow[];
    if (query.includes('FROM "ai-search".projects')) {
      rows = [
        {
          id: "default",
          config: JSON.stringify({
            domain: "brand.example",
            brand: "Brand",
            location: 2840,
            language: "en",
            competitors: rivals,
            gscSite: site,
          }),
        },
      ];
    } else if (query.includes('FROM "ai-search".answers')) {
      expect(values).toContain(runId);
      rows = answers;
    } else if (query.includes('FROM "ai-search".checks')) {
      // A check cancelled before its first answer must not replace a plan.
      expect(query).toMatch(
        /ORDER BY \(\?::boolean AND completed_at IS NULL\)/,
      );
      expect(values).toContain(true);
      rows = hasCheck
        ? [
            {
              projectId: "default",
              runId,
              startedAt: "2026-12-12T00:00:00Z",
              completedAt: finished ? "2026-12-12T01:00:00Z" : null,
              total: answers.length,
              summary: null,
            },
          ]
        : [];
    } else if (query.includes('FROM "ai-search".prompts')) {
      rows = [
        { id: "wide", funnel: "middle" },
        { id: "narrow", funnel: "middle" },
      ];
    } else {
      throw new Error(`Unexpected SQL: ${query}`);
    }
    return rows as Row[];
  };
  const warehouse = vi.fn<AppTools["warehouse"]["query"]>(async ({ sql }) => {
    const columns: string[] = [];
    if (!site) throw new Error("Search Console is disconnected");
    if (sql.includes("system.tables"))
      return {
        columns,
        rows: [{ database: "gsc", name: "keyword_site_report_by_site" }],
      };
    if (sql.includes("GROUP BY site"))
      return {
        columns,
        rows: [
          {
            site: site === "auto" ? "sc-domain:brand.example" : site,
            last: "2026-12-12",
          },
        ],
      };
    if (sql.includes("impressions"))
      return {
        columns,
        rows: [
          { query_key: wide.toLowerCase(), impressions: 5 },
          {
            query_key: narrow.toLowerCase().replace("?", ""),
            impressions: 20_000,
          },
        ],
      };
    throw new Error(`Unexpected warehouse SQL: ${sql}`);
  });
  const forbidden = vi.fn(() => {
    throw new Error("Only the warehouse tool is allowed");
  });
  const tools: AppTools = {
    warehouse: { query: warehouse },
    estimate: forbidden,
    catalog: forbidden,
    connections: forbidden,
    llm: Object.assign(forbidden, { start: forbidden, estimate: forbidden }),
    call: Object.assign(forbidden, { start: forbidden }),
    run: forbidden,
    fetch: Object.assign(forbidden, { public: forbidden }),
  };
  const run = async () => {
    const result = await plan.invoke(
      {},
      { sql, settings: settings.parse({}), tools },
    );
    expect(forbidden).not.toHaveBeenCalled();
    return result;
  };
  return { run, warehouse };
}

it.each([null])(
  "ranks rival wins by engine count and includes only third-party outreach domains without Search Console (%s)",
  async (site) => {
    const { run, warehouse } = fixture({ site });
    const { rows, runId: latest } = await run();
    expect(latest).toBe(runId);
    expect(rows.filter(({ kind }) => kind === "rival-win")).toMatchObject([
      {
        evidence: { engines: 3 },
        target: { section: "prompts", query: { prompt: "wide", run: runId } },
      },
      {
        evidence: { engines: 1 },
        target: { section: "prompts", query: { prompt: "narrow", run: runId } },
      },
    ]);
    expect(
      rows.filter(({ kind }) => kind === "competitor-only-domain"),
    ).toMatchObject([
      {
        evidence: { answers: 4 },
        target: {
          section: "citations",
          query: { domain: "potguides.example", run: runId },
        },
      },
    ]);
    expect(rows.map(({ impact }) => impact)).toEqual(
      rows.map(({ impact }) => impact).sort((a, b) => b - a),
    );
    expect(
      rows.every(
        ({ impact }) =>
          Number.isInteger(impact) && impact >= 0 && impact <= 100,
      ),
    ).toBe(true);
    expect(warehouse).not.toHaveBeenCalled();
  },
);

// "auto" is the default setting, so demand must apply to it too.
it.each(["sc-domain:brand.example", "auto"])(
  "ranks a high-impression query above a prompt lost on more engines (%s)",
  async (site) => {
    const { run, warehouse } = fixture({ site });
    const { rows } = await run();
    expect(rows.filter(({ kind }) => kind === "rival-win")).toMatchObject([
      {
        evidence: { engines: 1, impressions: 20_000 },
        target: { query: { prompt: "narrow" } },
      },
      {
        evidence: { engines: 3, impressions: 5 },
        target: { query: { prompt: "wide" } },
      },
    ]);
    expect(warehouse).toHaveBeenCalled();
  },
);

it("groups stored wrong claims by verified fact and counts distinct answers", async () => {
  const flag = {
    claim: "Brand is free",
    truth: "Plans start at $20.",
    severity: "high",
    excerpt: "Brand is free.",
  };
  const answer = sample("facts", "How much does Brand cost?", "gemini");
  const { run } = fixture({
    answers: [
      ...samples,
      {
        ...answer,
        branded: true,
        data: JSON.stringify({
          ok: true,
          mentions: [{ key: "me", position: 1 }],
          sources: [],
          facts: [flag, flag],
        }),
      },
    ],
  });
  const { rows } = await run();
  expect(rows.filter(({ kind }) => kind === "wrong-fact")).toMatchObject([
    {
      impact: 59,
      evidence: { answers: 1, engines: 1, highSeverityAnswers: 1 },
      target: { section: "facts", query: { run: runId, truth: flag.truth } },
    },
  ]);
});

it("has an empty plan when no check exists", async () => {
  const { run, warehouse } = fixture({
    hasCheck: false,
    site: "sc-domain:brand.example",
  });
  await expect(run()).resolves.toEqual({ runId: null, rows: [] });
  expect(warehouse).not.toHaveBeenCalled();
});

it("has an empty plan while the only check has no answers", async () => {
  const { run } = fixture({ finished: false, answers: [] });
  await expect(run()).resolves.toEqual({ runId: null, rows: [] });
});

it("keeps prompt losses on the same scale as citation domains and drops domains nobody can act on", async () => {
  const five: Engine[] = ["chatgpt", "aio", "aimode", "gemini", "copilot"];
  const answer = (
    promptId: string,
    engine: Engine,
    sources: string[],
    others: string[] = [],
  ) => ({
    ...sample(promptId, `Prompt ${promptId}`, engine),
    data: JSON.stringify({
      ok: true,
      mentions: [{ key: "one.example", name: "Rival One", position: 1 }],
      sources: sources.map((domain) => ({
        domain,
        url: `https://${domain}/page`,
        title: "Page",
      })),
      facts: [],
      others,
    }),
  });
  const answers = [
    // Rivals win "two" on 2 of 5 engines and "one" on 1 engine.
    answer(
      "two",
      "chatgpt",
      [
        "reddit.com",
        "youtube.com",
        "journals.plos.org",
        "journals.sagepub.com",
        "searchenginejournal.com",
        "businessjournals.com",
        "appleinsider.com",
        "appleinc.com",
        "nike.com",
        "usda.gov",
        "wikipedia.org",
        "poplanter.example",
        "plantpath.example",
        "potguides.example",
        "once.example",
      ],
      ["PO Planter Labs", "PO", "Apple", "Nike"],
    ),
    answer(
      "two",
      "aio",
      [
        "reddit.com",
        "youtube.com",
        "journals.plos.org",
        "journals.sagepub.com",
        "searchenginejournal.com",
        "businessjournals.com",
        "appleinsider.com",
        "appleinc.com",
        "nike.com",
        "usda.gov",
        "wikipedia.org",
        "poplanter.example",
        "plantpath.example",
        "potguides.example",
      ],
      ["PO Planter Labs", "PO", "Apple", "Nike"],
    ),
    answer("one", "gemini", ["reddit.com", "plantpath.example"]),
    // The brand is named on the other engines, so they are not losses.
    ...five.slice(3).map((engine) => ({
      ...sample("won", "Prompt won", engine),
      data: JSON.stringify({
        ok: true,
        mentions: [{ key: "me", name: "Brand", position: 1 }],
        sources: [],
        facts: [],
        others: [],
      }),
    })),
  ];
  const { run } = fixture({ answers });
  const { rows } = await run();
  const domains = rows
    .filter(({ kind }) => kind === "competitor-only-domain")
    .map(({ title }) => title);
  // Reference sources, an untracked rival's own site and one-off citations drop out.
  // "PO Planter Labs" covers poplanter.example; the short "PO" must not drop potguides.example.
  expect(domains.sort()).toEqual([
    "Get featured by creators on youtube.com",
    "Get mentioned on appleinsider.com",
    "Get mentioned on businessjournals.com",
    "Get mentioned on plantpath.example",
    "Get mentioned on potguides.example",
    "Get mentioned on searchenginejournal.com",
    "Take part in discussions on reddit.com",
  ]);
  // A prompt lost on 2 of 5 engines outranks a domain cited in 2 or 3 answers.
  const lost = rows.findIndex(
    ({ kind, target }) =>
      kind === "rival-win" &&
      target.query.run === runId &&
      "prompt" in target.query &&
      target.query.prompt === "two",
  );
  const firstDomain = rows.findIndex(
    ({ kind }) => kind === "competitor-only-domain",
  );
  expect(lost).toBeGreaterThanOrEqual(0);
  expect(lost).toBeLessThan(firstDomain);
});

it("caps citation domains so prompt losses stay in the plan", async () => {
  const domains = Array.from(
    { length: 30 },
    (_, index) => `site${index}.example`,
  );
  const answers = (["chatgpt", "aio", "gemini"] as Engine[]).map((engine) => ({
    ...sample("p", "Prompt p", engine),
    data: JSON.stringify({
      ok: true,
      mentions: [{ key: "one.example", name: "Rival One", position: 1 }],
      sources: domains.map((domain) => ({
        domain,
        url: `https://${domain}/`,
        title: "Page",
      })),
      facts: [],
      others: [],
    }),
  }));
  const { run } = fixture({ answers });
  const { rows } = await run();
  expect(
    rows.filter(({ kind }) => kind === "competitor-only-domain").length,
  ).toBeLessThanOrEqual(10);
  expect(rows.some(({ kind }) => kind === "rival-win")).toBe(true);
});
