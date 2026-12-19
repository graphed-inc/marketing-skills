import type {
  AppSql,
  AppTools,
  SqlParam,
  SqlRow,
  WarehouseRow,
} from "@graphed/cloud-sdk";
import { afterEach, expect, it, vi } from "vitest";
import { briefRequest, briefSchema } from "../brief.js";
import { settings, sourceSelection } from "../inputs.js";
import { addQueue, readItem } from "../queue-storage.js";
import { metricsSchema } from "../sources.js";
import { briefResponse } from "./fixtures.js";

const page = "https://northstar.example/subscriptions";
const period = { days: 28, through: "2026-12-10" };
const measured = {
  site: "sc-domain:northstar.example",
  from: "2026-11-13",
  through: "2026-12-10",
  position: 8.2,
  impressions: 5592,
  clicks: 461,
  page,
};

function warehouse(answers: {
  last?: string;
  totals?: WarehouseRow[];
  pages?: WarehouseRow[] | Error;
}) {
  return vi.fn<AppTools["warehouse"]["query"]>(async ({ sql }) => {
    let rows: WarehouseRow[] = [];
    if (sql.includes("system.tables")) rows = [{ database: "gsc" }];
    else if (sql.includes("max(date)"))
      rows = [{ site: measured.site, last: answers.last ?? "2026-12-12" }];
    else if (sql.includes(".keyword_page_report")) {
      if (answers.pages instanceof Error) throw answers.pages;
      rows = answers.pages ?? [{ keyword: "coffee subscriptions", page }];
    } else
      rows = answers.totals ?? [
        {
          keyword: "coffee subscriptions",
          clk: "461",
          impr: "5592",
          pos: 8.2,
        },
      ];
    return { columns: [], rows };
  });
}

/** Answers like `warehouse`, but each read that matches takes `ms`. */
function slowWarehouse(slow: (sql: string) => boolean, ms: number) {
  const query = warehouse({});
  return vi.fn<AppTools["warehouse"]["query"]>(async (input) => {
    if (slow(input.sql))
      await new Promise((resolve) => setTimeout(resolve, ms));
    return query(input);
  });
}

afterEach(() => {
  vi.useRealTimers();
});

type Stored = { id: string; keyword: string; metrics: string };
/** Keeps queue rows the way the plugin's own statements write them. */
function queueStore(stored: Stored[] = []) {
  const sql: AppSql = async <Row extends SqlRow>(
    statement: TemplateStringsArray,
    ...params: SqlParam[]
  ) => {
    const query = statement.join("?");
    let rows: SqlRow[] = [];
    if (query.includes('"seo-research".projects'))
      rows = [{ id: "north", domain: "northstar.example", gscSite: "auto" }];
    else if (query.includes('UPDATE "seo-writer".queue')) {
      const updates: { keyword: string; metrics: object }[] = JSON.parse(
        String(params.find((value) => String(value).startsWith("["))),
      );
      for (const row of stored) {
        const update = updates.find(({ keyword }) => keyword === row.keyword);
        const found = update && metricsSchema.parse(update.metrics);
        if (found?.searchConsole)
          row.metrics = JSON.stringify({
            ...JSON.parse(row.metrics),
            searchConsole: found.searchConsole,
          });
      }
    } else if (query.includes('INSERT INTO "seo-writer".queue')) {
      const additions: { id: string; keyword: string; metrics: object }[] =
        JSON.parse(
          String(params.find((value) => String(value).startsWith("["))),
        );
      for (const { id, keyword, metrics } of additions)
        if (!stored.some((row) => row.keyword === keyword)) {
          stored.push({ id, keyword, metrics: JSON.stringify(metrics) });
          rows.push({ id, keyword });
        }
    } else if (query.includes('SELECT id, keyword FROM "seo-writer".queue'))
      rows = stored.map(({ id, keyword }) => ({ id, keyword }));
    else if (query.includes("SELECT id, keyword, status"))
      rows = stored
        .filter(({ id }) => params.includes(id))
        .map(({ id, keyword, metrics }) => ({
          id,
          keyword,
          status: "queued",
          searchConsole:
            JSON.stringify(JSON.parse(metrics).searchConsole) ?? null,
        }));
    return rows as Row[];
  };
  return { sql, stored };
}

const opportunity = (
  searchConsole: { days: number; through: string } | undefined = period,
) =>
  sourceSelection.parse({
    source: "manual",
    keywords: ["Coffee  Subscriptions"],
    ...(searchConsole ? { searchConsole } : {}),
  });

it("saves the project's own Search Console numbers, dates and ranking page", async () => {
  const query = warehouse({});
  const { sql, stored } = queueStore();
  const { items, added } = await addQueue(sql, "north", opportunity(), 100, {
    query,
  });
  expect(added).toBe(1);
  expect(JSON.parse(stored[0]?.metrics ?? "{}")).toEqual({
    volume: null,
    kd: null,
    intent: null,
    cpc: null,
    searchConsole: measured,
  });
  for (const [{ sql: text, params }] of query.mock.calls.slice(2)) {
    expect(text).toContain("site = %(site)s AND search_type = 'web'");
    expect(params).toMatchObject({
      site: measured.site,
      keywords: ["coffee subscriptions"],
      ...period,
    });
  }
  // A reload or a later Run reads the same evidence back.
  expect(
    (await readItem(sql, "north", items[0]?.id ?? "")).searchConsole,
  ).toEqual(measured);
});

it("adds the evidence to a keyword that is already queued", async () => {
  const { sql, stored } = queueStore([
    {
      id: "old",
      keyword: "coffee subscriptions",
      metrics: JSON.stringify({ volume: 900, kd: 20, intent: null, cpc: null }),
    },
  ]);
  const result = await addQueue(sql, "north", opportunity(), 100, {
    query: warehouse({}),
  });
  expect(result).toEqual({
    items: [{ id: "old", keyword: "coffee subscriptions" }],
    added: 0,
  });
  expect(JSON.parse(stored[0]?.metrics ?? "{}")).toMatchObject({
    volume: 900,
    searchConsole: measured,
  });
});

it("dates the evidence by the days Search Console actually has", async () => {
  const { sql, stored } = queueStore();
  await addQueue(sql, "north", opportunity(), 100, {
    query: warehouse({ last: "2026-12-07", pages: new Error("No table") }),
  });
  expect(JSON.parse(stored[0]?.metrics ?? "{}").searchConsole).toEqual({
    ...measured,
    from: "2026-11-10",
    through: "2026-12-07",
    page: null,
  });
});

it("queues the keyword without evidence when Search Console has none", async () => {
  for (const query of [
    warehouse({ totals: [] }),
    vi
      .fn<AppTools["warehouse"]["query"]>()
      .mockRejectedValue(new Error("Warehouse unavailable")),
  ]) {
    const { sql, stored } = queueStore();
    expect(
      (await addQueue(sql, "north", opportunity(), 100, { query })).added,
    ).toBe(1);
    expect(stored[0]?.metrics).not.toContain("searchConsole");
  }
});

it("saves the keyword without evidence when the reads together take too long", async () => {
  vi.useFakeTimers();
  // Each read is within its own limit, but together they outlast the request.
  const query = slowWarehouse(() => true, 4_000);
  const { sql, stored } = queueStore();
  const saved = addQueue(sql, "north", opportunity(), 100, { query });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(stored).toHaveLength(1);
  expect(stored[0]?.metrics).not.toContain("searchConsole");
  expect((await saved).added).toBe(1);
  expect(vi.getTimerCount()).toBe(2);
  await vi.runAllTimersAsync();
  expect(stored[0]?.metrics).not.toContain("searchConsole");
});

it("starts no more reads once the time limit has passed", async () => {
  vi.useFakeTimers();
  const query = slowWarehouse(() => true, 15_000);
  const { sql, stored } = queueStore();
  const saved = addQueue(sql, "north", opportunity(), 100, { query });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(stored).toHaveLength(1);
  await saved;
  await vi.runAllTimersAsync();
  expect(query).toHaveBeenCalledTimes(1);
});

it("keeps the numbers when only the ranking page read is slow", async () => {
  vi.useFakeTimers();
  const query = slowWarehouse(
    (text) => text.includes(".keyword_page_report"),
    15_000,
  );
  const { sql, stored } = queueStore();
  const saved = addQueue(sql, "north", opportunity(), 100, { query });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(stored).toHaveLength(1);
  await saved;
  expect(JSON.parse(stored[0]?.metrics ?? "{}").searchConsole).toEqual({
    ...measured,
    page: null,
  });
});

it("leaves no timer running after a quick read", async () => {
  vi.useFakeTimers();
  const { sql } = queueStore();
  await addQueue(sql, "north", opportunity(), 100, { query: warehouse({}) });
  expect(vi.getTimerCount()).toBe(0);
});

it("leaves manual keywords and items saved before this alone", async () => {
  const query = warehouse({});
  const { sql, stored } = queueStore();
  const manual = sourceSelection.parse({
    source: "manual",
    keywords: ["decaf beans"],
  });
  const { items } = await addQueue(sql, "north", manual, 100, { query });
  expect(query).not.toHaveBeenCalled();
  expect(stored[0]?.metrics).not.toContain("searchConsole");
  expect(
    (await readItem(sql, "north", items[0]?.id ?? "")).searchConsole,
  ).toBeUndefined();
  expect(
    metricsSchema.parse({ volume: 1, searchConsole: { clicks: "many" } }),
  ).toEqual({ volume: 1, kd: null, intent: null, cpc: null });
});

const briefInput = {
  keyword: "coffee subscriptions",
  language: "en",
  profile: settings.parse({}).voice,
  serp: { organic: [], questions: [] },
  pages: [
    { url: page, title: "Subscriptions", clicks: 461, sources: ["gsc" as const] },
    {
      url: "https://northstar.example/coffee-guide",
      title: "Coffee guide",
      clicks: 20,
      sources: ["gsc" as const],
    },
  ],
};
const messages = (input: Parameters<typeof briefRequest>[0]) => {
  const { request, candidates } = briefRequest(input);
  const [system, user] = request.messages;
  return {
    system: system?.content ?? "",
    evidence: JSON.parse(user?.content ?? "{}"),
    urls: candidates.map(({ url }) => url),
  };
};

it("gives the brief the saved evidence, and keeps other briefs unchanged", () => {
  const plain = messages(briefInput);
  expect(plain.system).not.toContain("Search Console");
  expect(plain.evidence).not.toHaveProperty("searchConsole");
  const article = messages({ ...briefInput, searchConsole: measured });
  expect(article.evidence.searchConsole).toEqual(measured);
  expect(article.system).toContain("Search Console");
  expect(article.system).toContain("does not compete");
  expect(article.urls).toContain(page);
});

it("plans a refresh of the ranking page only when asked to", () => {
  const headings = [{ level: 2, text: "How our subscription works" }];
  const refresh = messages({
    ...briefInput,
    searchConsole: measured,
    refresh: { url: page, headings },
    pages: [
      ...briefInput.pages,
      { ...briefInput.pages[0], url: "https://www.northstar.example/subscriptions/" },
    ],
  });
  expect(refresh.evidence.refresh).toEqual({ url: page, headings });
  expect(refresh.system).toContain("refresh of the existing page");
  expect(refresh.system).not.toContain("does not compete");
  // A page must not be told to link to itself.
  expect(refresh.urls).toEqual(["https://northstar.example/coffee-guide"]);
});

it("reads briefs saved with and without evidence", () => {
  expect(briefSchema.parse(briefResponse)).not.toHaveProperty("refreshUrl");
  expect(
    briefSchema.parse({
      ...briefResponse,
      searchConsole: measured,
      refreshUrl: page,
    }),
  ).toMatchObject({ searchConsole: measured, refreshUrl: page });
});
