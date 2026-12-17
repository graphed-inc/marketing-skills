import { AsyncLocalStorage } from "node:async_hooks";
import type {
  AppSql,
  StepContext,
  WarehouseValue,
  tools,
} from "@graphed/cloud-sdk";
import { drizzle } from "drizzle-orm/pg-proxy";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { settings, type Settings } from "../inputs.js";
import estimate from "../queries/estimate.js";
import mappingDiagnostics from "../queries/mapping-diagnostics.js";
import { initialSetup, type SetupState } from "../setup.js";
import { toolIds } from "../sources.js";
import { runResearch } from "../workflows/research.js";

it("reuses and prices stored buyer research after a failed run until it expires", async () => {
  const storedAd = { id: "meta:first.example:1001", headline: "Reports in minutes" };
  const config = settings.parse({
    brand: { name: "Brand", domain: "brand.example" },
    competitors: [
      { name: "First", domain: "first.example" },
      { name: "Second", domain: "second.example" },
    ],
  });
  const stored = new Map<string, { result: string; expiresAt: string }>();
  let setupState: SetupState | null = null;
  let snapshotWarnings: string[] = [];
  const projections = new Set<string>();
  let latestSnapshot: string | undefined;
  const batchRows = new Map<string, Map<string, string>>();
  const runOrder: string[] = [];
  let failDiagnosticsWrite = false;
  const db = drizzle(async (query, params) => {
    if (query.startsWith('insert into "ad-spy"."mapping_diagnostics"')) {
      if (failDiagnosticsWrite) throw new Error("Fixture App DB write failed");
      const [runId, label, batch] = z.tuple([z.string(), z.string(), z.string()]).parse(params.slice(0, 3));
      const batches = batchRows.get(runId) ?? new Map<string, string>();
      batches.set(label, batch);
      batchRows.set(runId, batches);
    }
    if (query.startsWith('delete from "ad-spy"."mapping_diagnostics"')) {
      const keep = z.number().parse(params[0]);
      const newest = runOrder.filter((id) => batchRows.has(id)).slice(-keep);
      for (const id of batchRows.keys()) {
        if (!newest.includes(id)) batchRows.delete(id);
      }
    }
    if (query.includes('from "ad-spy"."mapping_diagnostics"') && query.startsWith("select")) {
      const latest = runOrder.filter((id) => batchRows.has(id)).at(-1);
      const batches = latest && batchRows.get(latest);
      return {
        rows: latest && batches
          ? [...batches].sort(([a], [b]) => a.localeCompare(b))
              .map(([label, batch]) => [latest, label, batch])
          : [],
      };
    }
    if (query.startsWith('insert into "ad-spy"."runs"'))
      runOrder.push(z.string().parse(params[0]));

    if (setupState && query.includes('from "ad-spy"."setup"'))
      return {
        rows: query.startsWith('select "config"')
          ? [[null]]
          : [["install", 1, JSON.stringify(setupState), null, null]],
      };
    if (query.includes('from "ad-spy"."research"')) {
      return {
        rows: latestSnapshot && params[0] === config.brand.domain
          ? [["retry", config.brand.domain, "2026-12-13", latestSnapshot]]
          : [],
      };
    }
    if (query.startsWith('insert into "ad-spy"."research_projections"')) projections.add("matrix");
    if (query.startsWith('insert into "ad-spy"."research_cell_projections"')) projections.add("cells");
    if (query.startsWith('insert into "ad-spy"."research"')) {
      latestSnapshot = z.string().parse(params.at(-1));
      const snapshot = JSON.parse(latestSnapshot);
      snapshotWarnings = z
        .object({ warnings: z.array(z.string()) })
        .parse(snapshot).warnings;
    }
    if (query.includes('from "ad-spy"."ads"') && query.includes("group by"))
      return { rows: [["first.example", "meta", 1]] };
    if (query.includes('from "ad-spy"."ads"'))
      return {
        rows: [
          [
            storedAd.id,
            storedAd.headline,
            null,
            null,
            null,
            "image",
            null,
            null,
            null,
            null,
            null,
            "first.example",
          ],
        ],
      };
    if (
      query.startsWith('insert into "ad-spy"."runs"') ||
      query.startsWith('update "ad-spy"."tool_calls"')
    )
      return { rows: [["updated"]] };
    if (query.startsWith('insert into "ad-spy"."tool_cache"')) {
      const [tool, hash, , result, expiresAt] = z
        .array(z.string())
        .parse(params);
      if (tool && hash && result && expiresAt)
        stored.set(`${tool}:${hash}`, { result, expiresAt });
    }
    if (query.startsWith('select "result" from "ad-spy"."tool_cache"')) {
      const [tool, hash, now] = z.array(z.string()).parse(params);
      const cached = stored.get(`${tool}:${hash}`);
      if (cached && now && cached.expiresAt > now)
        return { rows: [[cached.result]] };
    }
    return { rows: [] };
  });
  let failMapping = true;
  let mixedMatrix = false;
  let emptyVoiceMap = false;
  let emptyAdMap = false;
  let diagnosticReply = false;
  let draftPersona = "Agency";
  let llmCalls = 0;
  const llm = vi.fn(async (input: Parameters<typeof tools.llm>[0]) => {
    const key = input.idempotencyKey;
    if (failMapping && key?.includes("map-voices"))
      throw new Error("Mapping failed");
    const value: WarehouseValue =
      key === "ad-spy:profile"
        ? {
            category: "Reporting",
            product: null,
            alternatives: null,
            exaQuery: null,
            personas: ["Agency"],
            redditQueries: ["weekly reports"],
            youtubeQueries: ["tool reviews"],
          }
        : key?.startsWith("ad-spy:matrix")
          ? {
              personas: mixedMatrix ? ["Agency", "agency", " "] : [draftPersona],
              needs: [{ kind: "pain", label: "Manual reporting" }],
            }
          : key?.includes("map-voices")
            ? diagnosticReply
              ? key.endsWith(":empty")
                ? []
                : [{ item: 0, persona: 0, need: 0, weight: 1,
                    statesNeed: true, supportingPhrase: "I stopped using spreadsheets" }]
              : emptyVoiceMap
              ? []
              : [{
                  item: 0,
                  persona: 0,
                  need: 0,
                  weight: 1,
                  statesNeed: true,
                  supportingPhrase: "updating a spreadsheet",
                }]
            : emptyAdMap || key?.endsWith(":rows") && diagnosticReply ? [] : [
                { item: 0, persona: 0, need: 0, weight: 1 },
                ...(diagnosticReply ? [
                  { item: 7, persona: 0, need: 0, weight: 1 },
                  { item: 0, persona: 9, need: 0, weight: 1 },
                ] : []),
              ];
    return {
      text: diagnosticReply && key === "ad-spy:map-voices:0" ? "é".repeat(5000) : JSON.stringify(value),
      finishReason: "stop",
      usage: { inputTokens: 100, outputTokens: 32 },
      json: value,
      model: "fixture",
      run: `trn_${++llmCalls}`,
      billedMicros: 100,
    };
  });
  let toolCalls = 0;
  const call = vi.fn<typeof tools.call>(async (tool) => {
    const output: WarehouseValue =
      tool === toolIds.reddit
        ? { posts: [{ permalink: "/r/agency/comments/first/reporting/" }] }
        : tool === toolIds.redditComments
          ? {
              comments: [
                { body: "I spend Mondays updating a spreadsheet." },
                { body: "My clients ask for spend every morning." },
              ],
            }
          : tool === toolIds.youtube
            ? { videos: [] }
            : { results: [] };
    return { output, run: `tool_${++toolCalls}`, billedMicros: 100 };
  });
  const publicFetch = vi.fn(async () => ({
    status: 200,
    headers: { "content-type": "text/html" },
    body: "<p>Reporting tools for agencies</p>",
  }));
  const storage = Reflect.get(
    globalThis,
    Symbol.for("WORKFLOW_STEP_CONTEXT_STORAGE"),
  );
  if (!(storage instanceof AsyncLocalStorage))
    throw new Error("Missing workflow step storage");
  const sql: AppSql = async () => [];
  const unexpected = () => {
    throw new Error("Estimate must not invoke tools");
  };
  const queryContext = {
    db,
    sql,
    settings: config,
    user: null,
    tools: {
      estimate: unexpected,
      catalog: unexpected,
      connections: unexpected,
      fetch: Object.assign(unexpected, { public: unexpected }),
      warehouse: { query: unexpected },
      call: { start: unexpected },
      llm: { start: unexpected, estimate: unexpected },
      run: unexpected,
    },
  };
  const price = (exa?: boolean, draft?: Settings, setup?: boolean, rebuildNeeds?: boolean) =>
    estimate.handler({ exa, draft, setup, rebuildNeeds }, queryContext);
  const log = { info: vi.fn(), warn: vi.fn() };
  const globals = [
    [
      "context",
      (
        callback: (
          ctx: Pick<StepContext<Settings>, "db" | "sql" | "settings"> & {
            tools: {
              fetch: { public: typeof publicFetch };
              llm: typeof llm;
              call: typeof call;
            };
            log: typeof log;
          },
        ) => Promise<object>,
      ) =>
        callback({
          db,
          sql,
          settings: config,
          tools: { fetch: { public: publicFetch }, llm, call },
          log,
        }),
    ],
    ["progress", async () => {}],
  ].map(([name, value]) => ({
    key: Symbol.for(`graphed.workflow.${name}`),
    value,
  }));
  const previous = globals.map(({ key }) => Reflect.get(globalThis, key));
  const start = new Date("2026-12-13T00:00:00Z");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(start);
  try {
    for (const { key, value } of globals) Reflect.set(globalThis, key, value);
    const run = (id: string, exa = false, attempt?: string, rebuildNeeds = false) =>
      storage.run({ workflowMetadata: { workflowRunId: id } }, () =>
        runResearch({ confirmed: true, exa, attempt, rebuildNeeds }),
      );
    const fresh = (await price(false)).research;
    expect(fresh).toMatchObject({
      credits: 3.026,
      toolCredits: 2.162,
      maxCredits: 7.6648,
      llmCalls: 20,
    });
    await expect(run("first")).rejects.toThrow("Mapping failed");
    expect(call.mock.calls.map(([tool]) => tool)).toEqual([
      toolIds.reddit,
      toolIds.redditComments,
      toolIds.youtube,
    ]);
    expect(llm.mock.calls[0]?.[0].idempotencyKey).toBe("ad-spy:profile");

    vi.setSystemTime(start.getTime() + 2 * 60 * 60_000);
    expect((await price(false)).research).toMatchObject({
      credits: 0.135,
      toolCredits: 0,
      maxCredits: 0.734,
      llmCalls: 3,
      redditQueries: 0,
      youtubeQueries: 0,
      commentsPerQuery: 0,
      exaCalls: 0,
    });
    expect((await price(true)).research.toolCredits).toBe(2.967);
    expect(
      (await price(false, { ...config, transcripts: !config.transcripts }))
        .research,
    ).toEqual(fresh);
    failMapping = false;
    llm.mockClear();
    call.mockClear();
    mixedMatrix = true;
    const result = await run("retry");
    mixedMatrix = false;
    expect(result).toMatchObject({
      voices: 2,
      voicesMapped: 1,
      adsSampled: 1,
      adsMapped: 1,
      category: "Reporting",
      warnings: ["Matrix personas dropped 2 items (1 invalid, 1 duplicate)."],
    });
    expect(snapshotWarnings).toEqual(result.warnings);
    expect(llm.mock.calls.map(([input]) => input.idempotencyKey)).toEqual([
      "ad-spy:matrix",
      "ad-spy:map-voices:0",
      "ad-spy:map-ads:0",
    ]);
    expect(call).not.toHaveBeenCalled();
    expect(publicFetch).toHaveBeenCalledTimes(1);

    llm.mockClear();
    draftPersona = "In-house team";
    await run("rerun");
    expect(llm.mock.calls.map(([input]) => input.idempotencyKey)).toEqual([
      "ad-spy:map-voices:0",
      "ad-spy:map-ads:0",
    ]);

    expect(llm.mock.calls[0]?.[0].messages[1]?.content).toContain('"personas":["Agency"]');

    llm.mockClear();
    const reused = (await price(false)).research;
    expect(reused).toMatchObject({ llmCalls: 2, credits: 0.0883, maxCredits: 0.5877 });
    expect((await price(false, undefined, undefined, true)).research).toMatchObject({
      llmCalls: 3, credits: 0.135, maxCredits: 0.734,
    });
    expect((await price(false, { ...config, brand: { ...config.brand, domain: "other.example" } })).research)
      .toEqual(fresh);
    await run("rebuild", false, undefined, true);
    expect(llm.mock.calls[0]?.[0].idempotencyKey).toBe("ad-spy:matrix");
    expect(llm.mock.calls[1]?.[0].messages[1]?.content).toContain('"personas":["In-house team"]');

    llm.mockClear();
    await run("exa", true);
    expect(llm.mock.calls.map(([input]) => input.idempotencyKey)).toEqual([
      "ad-spy:profile", "ad-spy:map-voices:0", "ad-spy:map-ads:0",
    ]);
    expect(call.mock.calls.map(([tool]) => tool)).toEqual([toolIds.exa]);

    const attempt = "0b505aef-d632-4736-9c8b-8cf1e8a96166";
    setupState = {
      step: "research",
      pending: attempt,
      values: {
        ...initialSetup(config).values,
        category: "Setup category",
        exa: true,
      },
    };
    // Setup and the default query should both reuse compatible workspace evidence.
    expect((await price(true, undefined, false)).research.toolCredits).toBe(0);
    expect((await price(undefined, undefined, true)).research).toMatchObject({
      toolCredits: 0,
      exaCalls: 0,
      llmCalls: 2,
    });
    expect((await price()).research).toEqual((await price(undefined, undefined, true)).research);
    llm.mockClear();
    call.mockClear();
    await run("setup-research", true, attempt);
    expect(llm.mock.calls.map(([input]) => input.idempotencyKey)).toEqual([
      "ad-spy:map-voices:0", "ad-spy:map-ads:0",
    ]);
    expect(call).not.toHaveBeenCalled();
    setupState = null;

    vi.setSystemTime(start.getTime() + 7 * 24 * 60 * 60_000);
    llm.mockClear();
    call.mockClear();
    expect((await price(false)).research.llmCalls).toBe(fresh.llmCalls - 1);
    await run("expired");
    expect(llm.mock.calls[0]?.[0].idempotencyKey).toBe("ad-spy:profile");
    expect(call).toHaveBeenCalledTimes(3);

    emptyVoiceMap = true;
    await expect(run("ads-only")).resolves.toMatchObject({
      voicesMapped: 0,
      adsMapped: 1,
      warnings: ["map-voices:0 yielded no usable cell tags."],
    });
    emptyAdMap = true;
    const previousSnapshot = latestSnapshot;
    await expect(run("no-matches")).rejects.toThrow(
      "No usable cell matches were found for buyer comments or competitor ads",
    );
    expect(latestSnapshot).toBe(previousSnapshot);

    emptyAdMap = false;
    diagnosticReply = true;
    await expect(run("with-diagnostics")).resolves.toMatchObject({
      voicesMapped: 0,
      adsMapped: 1,
    });
    expect([...batchRows.keys()]).toEqual(["ads-only", "no-matches", "with-diagnostics"]);
    const diagnostics = await mappingDiagnostics.handler({}, queryContext);
    expect(diagnostics).toMatchObject({
      runId: "with-diagnostics",
      batches: [
        {
          label: "map-ads:0",
          sentIds: [0],
          itemIds: [storedAd.id],
          counts: { unknownId: 1, invalidCell: 1, repairUsed: 1, emptyReply: 1 },
          replies: [
            { echoedIds: [0, 7] },
            { label: "map-ads:0:rows", sentIds: [0], itemIds: [storedAd.id], echoedIds: [] },
          ],
        },
        {
          label: "map-voices:0",
          sentIds: [0, 1],
          counts: { excerptMismatch: 1, repairUsed: 1, emptyReply: 1 },
          replies: [
            {
              text: "é".repeat(2048),
              finishReason: "stop",
              usage: { inputTokens: 100, outputTokens: 32 },
              echoedIds: [0],
            },
            { label: "map-voices:0:empty", echoedIds: [] },
          ],
        },
      ],
    });

    failDiagnosticsWrite = true;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await expect(run("diagnostic-write-fails")).resolves.toMatchObject({ adsMapped: 1 });
      expect(warn).toHaveBeenCalledTimes(2);
      expect(projections).toEqual(new Set(["matrix", "cells"]));
      expect(await mappingDiagnostics.handler({}, queryContext)).toEqual(diagnostics);
    } finally {
      warn.mockRestore();
    }
  } finally {
    globals.forEach(({ key }, index) =>
      Reflect.set(globalThis, key, previous[index]),
    );
    vi.useRealTimers();
  }
});
