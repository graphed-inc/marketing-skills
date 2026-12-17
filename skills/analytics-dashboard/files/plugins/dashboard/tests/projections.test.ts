import type { AsyncLocalStorage } from "node:async_hooks";
import type {
  ActionTools,
  AppSql,
  QueryTools,
  SqlParam,
  SqlRow,
} from "@graphed/cloud-sdk";
import { drizzle } from "drizzle-orm/pg-proxy";
import { expect, it, vi } from "vitest";
import warehouseSyncAction, {
  options as warehouseSyncOptions,
} from "../actions/on-warehouse-sync.js";
import refreshBoardAction from "../actions/refresh-board.js";
import refreshSourcesAction from "../actions/refresh-sources.js";
import { boardInput, type SourceTarget } from "../inputs.js";
import board from "../queries/board.js";
import columns from "../queries/columns.js";
import sources from "../queries/sources.js";
import suggestionEstimate from "../queries/suggestion-estimate.js";
import { refreshBoard, refreshSources } from "../workflows/refresh.js";
import { persistBoard } from "../workflows/save-board.js";

const runStatuses = new Map<string, Promise<"completed" | "failed">>();
const joinedRuns: string[] = [];
vi.mock(import("workflow/api"), async (original) => {
  const api = await original();
  class FixtureRun<Result> extends api.Run<Result> {
    override get status() {
      const status = runStatuses.get(this.runId);
      if (!status) throw new Error("Missing fixture workflow status");
      return status;
    }
  }
  return {
    ...api,
    getRun<Result>(runId: string) {
      joinedRuns.push(runId);
      return new FixtureRun<Result>(runId);
    },
  };
});

const config = boardInput.parse({
  title: "Orders",
  schema: "sales",
  table: "orders",
  dateColumn: "day",
  measure: { kind: "count" },
  groupBy: "channel",
});
const window = { start: "2026-12-01", end: "2026-12-13" };
const selection = { config, ...window };
const snapshot = { status: "empty", ...selection };
const sourceList = [{ schema: "sales", tables: ["orders"] }];
const sourceColumns = [{ name: "day", type: "Date", kind: "date" }];
const estimate = { label: "Up to 1 credit", fingerprint: "f".repeat(64) };

function fixture(
  warm = true,
  asOf = new Date().toISOString(),
  schema = "sales",
) {
  const statements: string[] = [];
  const receipts = new Set<string>();
  const claims = new Map<string, string>();
  const locks = new Set<string>();
  const boards = new Map<string, (string | typeof snapshot | null)[]>();
  const drafts = [snapshot, asOf];
  const savedBoards = new Map<string, (string | number | object | null)[]>();
  const catalog = new Map<
    string,
    (typeof sourceList | typeof estimate | string | null)[]
  >();
  const fields = new Map<string, [typeof sourceColumns, string]>();
  if (warm) {
    catalog.set("sources", [
      schema === "sales" ? sourceList : [{ schema, tables: ["orders"] }],
      asOf,
    ]);
    catalog.set("estimate:sales", [estimate, asOf]);
    fields.set(`${schema}/orders`, [sourceColumns, asOf]);
  }
  const db = drizzle(async (statement, params) => {
    statements.push(statement);
    if (statement.includes('"refresh_claims"')) {
      const [key, runId] = params;
      if (statement.startsWith("insert") && !claims.has(key)) {
        claims.set(key, runId);
        return { rows: [[runId]] };
      }
      if (statement.startsWith("select") && claims.has(key))
        return { rows: [[claims.get(key)]] };
      if (statement.startsWith("delete") && claims.get(key) === runId)
        claims.delete(key);
      return { rows: [] };
    }
    if (
      statement.startsWith('insert into "dashboard"."warehouse_sync_events"')
    ) {
      const [sourceId, syncedAt] = params;
      const key = JSON.stringify([sourceId, syncedAt]);
      if (receipts.has(key)) return { rows: [] };
      receipts.add(key);
      return { rows: [[sourceId]] };
    }
    if (statement.startsWith("insert")) {
      if (statement.includes('"boards"')) {
        const [
          id,
          title,
          schema,
          table,
          dateColumn,
          measure,
          groupBy,
          filters,
          range,
          position,
        ] = params;
        const row = [
          id,
          title,
          schema,
          table,
          dateColumn,
          JSON.parse(measure),
          groupBy,
          JSON.parse(filters),
          range,
          position,
          asOf,
          asOf,
        ];
        savedBoards.set(id, row);
        return { rows: [row] };
      }
      if (statement.includes('"board_snapshots"')) {
        const [boardKey, fingerprint, start, end, data, timestamp, boardId] =
          params;
        boards.set(JSON.stringify([boardKey, fingerprint, start, end]), [
          boardKey,
          fingerprint,
          start,
          end,
          JSON.parse(data),
          timestamp,
          boardId,
        ]);
      } else if (statement.includes('"source_columns"')) {
        const [schema, table, columns, timestamp] = params;
        fields.set(`${schema}/${table}`, [JSON.parse(columns), timestamp]);
      } else if (statement.includes('"source_catalog"')) {
        const [key, data, timestamp] = params;
        catalog.set(key, [data === null ? null : JSON.parse(data), timestamp]);
      }
      return { rows: [] };
    }
    if (!statement.startsWith("select")) return { rows: [] };
    if (statement.includes('inner join "dashboard"."boards"')) {
      return {
        rows: Array.from(boards.values()).flatMap(
          ([, fingerprint, start, end, , timestamp, boardId]) => {
            const saved =
              typeof boardId === "string"
                ? savedBoards.get(boardId)
                : undefined;
            return saved
              ? [[fingerprint, start, end, timestamp, ...saved]]
              : [];
          },
        ),
      };
    }
    if (statement.includes('"boards"')) {
      if (statement.includes("count(*)"))
        return { rows: [[0, savedBoards.size]] };
      const saved = savedBoards.get(params[0]);
      return { rows: saved ? [saved] : [] };
    }
    if (statement.includes('"board_snapshots"')) {
      const found = boards.get(JSON.stringify(params.slice(0, 4)));
      return {
        rows: found
          ? [found]
          : warm && params[0] === ""
            ? [[...params.slice(0, 4), ...drafts, null]]
            : [],
      };
    }
    if (statement.includes('"source_columns"')) {
      if (!statement.includes(" where ")) {
        return {
          rows: Array.from(fields, ([key, [, timestamp]]) => [
            ...key.split("/"),
            timestamp,
          ]),
        };
      }
      const found = fields.get(`${params[0]}/${params[1]}`);
      return { rows: found ? [[params[0], params[1], ...found]] : [] };
    }
    if (statement.includes('"source_catalog"')) {
      const found = catalog.get(params[0]);
      return { rows: found ? [found] : [] };
    }
    return { rows: [] };
  });
  const query = vi
    .fn<QueryTools["warehouse"]["query"]>()
    .mockImplementation(async ({ sql, params }) => ({
      columns: [],
      rows: sql.includes("SELECT DISTINCT")
        ? [{ table_schema: schema, table_name: "orders" }]
        : sql.includes("information_schema")
          ? [
              {
                table_schema: schema,
                table_name: "orders",
                column_name: "day",
                data_type: "Date",
              },
              {
                table_schema: schema,
                table_name: "orders",
                column_name: "channel",
                data_type: "String",
              },
            ]
          : schema === "sales"
            ? []
            : [{ day: params?.end ?? "", value: 1 }],
    }));
  const unexpectedTool = () => {
    throw new Error("Unexpected fixture tool");
  };
  const tools = {
    warehouse: { query },
    call: Object.assign(unexpectedTool, { start: unexpectedTool }),
    estimate: unexpectedTool,
    catalog: unexpectedTool,
    connections: unexpectedTool,
    fetch: Object.assign(unexpectedTool, { public: unexpectedTool }),
    llm: Object.assign(unexpectedTool, {
      estimate: unexpectedTool,
      start: unexpectedTool,
    }),
    run: unexpectedTool,
  } satisfies ActionTools;
  const transaction = async <T>(run: (sql: AppSql) => Promise<T>) => {
    const held = new Set<string>();
    const sql: AppSql = async <Row extends SqlRow>(
      _strings: TemplateStringsArray,
      ...values: SqlParam[]
    ) => {
      const key = String(values[0]);
      const acquired = !locks.has(key) || held.has(key);
      if (acquired) {
        locks.add(key);
        held.add(key);
      }
      return [{ acquired }] as SqlRow[] as Row[];
    };
    try {
      return await run(sql);
    } finally {
      for (const key of held) locks.delete(key);
    }
  };
  const sql: AppSql = async () => [];
  return {
    transaction,
    asOf,
    statements,
    claims,
    fields,
    db,
    sql,
    user: null,
    tools,
    settings: { suggestions: true, defaultRange: 90, domain: undefined },
  };
}

it("reads a stored draft board in one DB statement and zero warehouse statements", async () => {
  const context = fixture();
  const result = await board.invoke(selection, context);
  expect(context.tools.warehouse.query).toHaveBeenCalledTimes(0);
  expect(context.statements).toHaveLength(1);
  expect(result).toEqual({ ...snapshot, asOf: context.asOf, stale: false });
});

const catalogQueries: {
  name: string;
  invoke: (context: ReturnType<typeof fixture>) => Promise<object | null>;
  target: SourceTarget;
}[] = [
  {
    name: "sources",
    invoke: (context) => sources.invoke({}, context),
    target: { kind: "sources" },
  },
  {
    name: "columns",
    invoke: (context) =>
      columns.invoke({ schema: "sales", table: "orders" }, context),
    target: { kind: "columns", schema: "sales", table: "orders" },
  },
  {
    name: "suggestion estimate",
    invoke: (context) =>
      suggestionEstimate.invoke({ schema: "sales" }, context),
    target: { kind: "estimate", schema: "sales" },
  },
];

it.each(catalogQueries)(
  "reads stored $name in one DB statement and zero warehouse statements",
  async ({ invoke }) => {
    const context = fixture();
    const result = await invoke(context);
    expect(result).toMatchObject({ asOf: context.asOf, stale: false });
    expect(context.tools.warehouse.query).toHaveBeenCalledTimes(0);
    expect(context.statements).toHaveLength(1);
  },
);

it("backfills a draft snapshot once per config and window", async () => {
  const context = fixture(false);
  const first = await board.invoke(selection, context);
  expect(first).toMatchObject({ status: "empty", asOf: expect.any(String) });
  expect(context.tools.warehouse.query).toHaveBeenCalledTimes(4);
  expect(context.statements).toHaveLength(5);
  expect(await board.invoke(selection, context)).toEqual(first);
  expect(context.tools.warehouse.query).toHaveBeenCalledTimes(4);

  await board.invoke({ ...selection, start: "2026-12-02" }, context);
  await board.invoke(
    { ...selection, config: { ...config, title: "Draft 2" } },
    context,
  );
  expect(context.tools.warehouse.query).toHaveBeenCalledTimes(12);
  expect(
    context.statements.filter((sql) =>
      sql.startsWith('delete from "dashboard"."board_snapshots"'),
    ),
  ).toHaveLength(3);
});

it.each(catalogQueries)(
  "backfills $name once and reuses the stored result",
  async ({ invoke }) => {
    const context = fixture(false);
    const first = await invoke(context);
    expect(first).toMatchObject({ asOf: expect.any(String), stale: false });
    expect(context.tools.warehouse.query).toHaveBeenCalledTimes(1);
    expect(context.statements).toHaveLength(4);
    expect(await invoke(context)).toEqual(first);
    expect(context.tools.warehouse.query).toHaveBeenCalledTimes(1);
  },
);

async function withFixtureStepContext<T>(
  context: ReturnType<typeof fixture>,
  run: () => Promise<T>,
) {
  const key = Symbol.for("graphed.workflow.context");
  const previous = Reflect.get(globalThis, key);
  Reflect.set(globalThis, key, (step: (value: typeof context) => Promise<T>) =>
    context.transaction((sql) => step({ ...context, sql })),
  );
  try {
    return await runAs("fixture-run", run);
  } finally {
    Reflect.set(globalThis, key, previous);
  }
}

function runAs<T>(workflowRunId: string, run: () => Promise<T>) {
  const storage: AsyncLocalStorage<{
    workflowMetadata: { workflowRunId: string };
  }> = Reflect.get(globalThis, Symbol.for("WORKFLOW_STEP_CONTEXT_STORAGE"));
  return storage.run({ workflowMetadata: { workflowRunId } }, run);
}

it("uses two App DB reads for the current default window after a queued save refresh", async () => {
  const context = fixture(false);
  await withFixtureStepContext(context, async () => {
    const saved = await persistBoard({ config }, "saved-board");
    expect(saved.id).toBe("saved-board");
    const selection = { id: saved.id };

    context.tools.warehouse.query.mockClear();
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const warehouse = context.tools.warehouse.query.getMockImplementation();
    if (!warehouse) throw new Error("Missing fake warehouse");
    context.tools.warehouse.query.mockImplementation(async (input) => {
      await gate;
      return warehouse(input);
    });
    const queuedRefresh = refreshBoard({
      selection: { ...selection, ...window },
      savedAt: saved.updatedAt,
    });
    try {
      await vi.waitFor(() =>
        expect(context.tools.warehouse.query).toHaveBeenCalled(),
      );
      await expect(
        context.transaction((sql) =>
          refreshBoardAction.handler(
            { selection, asOf: context.asOf },
            { ...context, sql },
          ),
        ),
      ).resolves.toEqual({ inFlight: true, asOf: context.asOf });
    } finally {
      release();
      await queuedRefresh;
    }
    expect(context.tools.warehouse.query).toHaveBeenCalledTimes(4);
    expect(context.statements).toContainEqual(
      expect.stringMatching(/^insert into "dashboard"."board_snapshots"/),
    );

    context.statements.length = 0;
    context.tools.warehouse.query.mockClear();
    expect(await board.invoke(selection, context)).toMatchObject({
      status: "empty",
      stale: false,
    });
    expect(context.statements).toHaveLength(2);
    expect(context.tools.warehouse.query).not.toHaveBeenCalled();
  });
});

it("serves a stale draft, refreshes it in a workflow, and coalesces requests for the same revision", async () => {
  const context = fixture(
    true,
    new Date(Date.now() - 60 * 60 * 1000).toISOString(),
  );
  const old = await board.invoke(selection, context);
  expect(old).toMatchObject({ stale: true, asOf: context.asOf });
  expect(context.tools.warehouse.query).not.toHaveBeenCalled();

  await withFixtureStepContext(context, async () => {
    await refreshBoard({ selection, asOf: context.asOf });
    await refreshBoard({ selection, asOf: context.asOf });
  });
  expect(context.tools.warehouse.query).toHaveBeenCalledTimes(4);
  expect(await board.invoke(selection, context)).toMatchObject({
    stale: false,
  });
});

it.each(catalogQueries)(
  "serves stale $name until its workflow writes a new row",
  async ({ invoke, target }) => {
    const context = fixture(
      true,
      new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
    );
    expect(await invoke(context)).toMatchObject({
      stale: true,
      asOf: context.asOf,
    });
    expect(context.tools.warehouse.query).not.toHaveBeenCalled();

    await withFixtureStepContext(context, async () => {
      await refreshSources({ target, asOf: context.asOf });
      await refreshSources({ target, asOf: context.asOf });
    });
    expect(context.tools.warehouse.query).toHaveBeenCalledTimes(1);
    expect(await invoke(context)).toMatchObject({ stale: false });
  },
);

it("keeps the last board snapshot when a refresh fails", async () => {
  const context = fixture(
    true,
    new Date(Date.now() - 60 * 60 * 1000).toISOString(),
  );
  context.tools.warehouse.query.mockRejectedValueOnce(
    new Error("Warehouse offline"),
  );
  await expect(
    context.transaction((sql) =>
      refreshBoardAction.handler(
        { selection, asOf: context.asOf },
        { ...context, sql },
      ),
    ),
  ).rejects.toThrow("Warehouse offline");
  expect(await board.invoke(selection, context)).toMatchObject({
    stale: true,
    asOf: context.asOf,
  });
  expect(context.tools.warehouse.query).toHaveBeenCalledTimes(1);
  expect(context.claims.size).toBe(0);
});

it.each([
  {
    name: "board window",
    refresh: (asOf: string) => refreshBoard({ selection, asOf }),
    warehouseQueries: 4,
  },
  {
    name: "source catalog",
    refresh: (asOf: string) =>
      refreshSources({ target: { kind: "sources" }, asOf }),
    warehouseQueries: 1,
  },
])(
  "concurrent refreshes of one stale $name share the active materialization",
  async ({ refresh, warehouseQueries }) => {
    const context = fixture(true, "2026-01-01T00:00:00.000Z");
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const warehouse = context.tools.warehouse.query.getMockImplementation();
    if (!warehouse) throw new Error("Missing fake warehouse");
    context.tools.warehouse.query.mockImplementation(async (input) => {
      await gate;
      return warehouse(input);
    });

    await withFixtureStepContext(context, async () => {
      joinedRuns.length = 0;
      const first = runAs("first-run", () => refresh(context.asOf));
      runStatuses.set(
        "first-run",
        first.then(
          () => "completed",
          () => "failed",
        ),
      );
      let second: ReturnType<typeof refresh> | undefined;
      let secondFinished = false;
      try {
        await vi.waitFor(() =>
          expect(context.tools.warehouse.query).toHaveBeenCalled(),
        );
        second = runAs("second-run", () => refresh(context.asOf));
        void second.then(
          () => {
            secondFinished = true;
          },
          () => {},
        );
        await vi.waitFor(() => expect(joinedRuns).toEqual(["first-run"]));
        expect(context.tools.warehouse.query).toHaveBeenCalledTimes(1);
        expect(secondFinished).toBe(false);
      } finally {
        release();
        await Promise.allSettled([first, second]);
        runStatuses.delete("first-run");
      }
      await expect(Promise.all([first, second])).resolves.toEqual([
        { refreshed: true },
        { refreshed: true },
      ]);
    });
    expect(context.tools.warehouse.query).toHaveBeenCalledTimes(
      warehouseQueries,
    );
    expect(context.claims.size).toBe(0);
  },
);

it.each([
  {
    name: "board window",
    refresh: (context: ReturnType<typeof fixture>) =>
      context.transaction((sql) =>
        refreshBoardAction.handler(
          { selection, asOf: context.asOf },
          { ...context, sql },
        ),
      ),
    read: (context: ReturnType<typeof fixture>) =>
      board.invoke(selection, context),
    warehouseQueries: 4,
  },
  {
    name: "source catalog",
    refresh: (context: ReturnType<typeof fixture>) =>
      context.transaction((sql) =>
        refreshSourcesAction.handler(
          { target: { kind: "sources" }, asOf: context.asOf },
          { ...context, sql },
        ),
      ),
    read: (context: ReturnType<typeof fixture>) => sources.invoke({}, context),
    warehouseQueries: 1,
  },
])(
  "concurrent actions refresh one stale $name inline",
  async ({ refresh, read, warehouseQueries }) => {
    const context = fixture(true, "2026-01-01T00:00:00.000Z");
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const warehouse = context.tools.warehouse.query.getMockImplementation();
    if (!warehouse) throw new Error("Missing fake warehouse");
    context.tools.warehouse.query.mockImplementation(async (input) => {
      await gate;
      return warehouse(input);
    });
    const first = refresh(context);
    const contenders = Promise.all([
      refresh(context),
      refresh(context),
      refresh(context),
    ]);
    try {
      await expect(contenders).resolves.toEqual(
        Array.from({ length: 3 }, () => ({
          inFlight: true,
          asOf: context.asOf,
        })),
      );
      await expect(read(context)).resolves.toMatchObject({
        asOf: context.asOf,
        stale: true,
      });
      await vi.waitFor(() =>
        expect(context.tools.warehouse.query).toHaveBeenCalledTimes(1),
      );
    } finally {
      release();
      await Promise.allSettled([first, contenders]);
    }
    await expect(first).resolves.toEqual({ refreshed: true });
    await expect(read(context)).resolves.toMatchObject({
      asOf: expect.not.stringMatching(context.asOf),
      stale: false,
    });
    expect(context.tools.warehouse.query).toHaveBeenCalledTimes(
      warehouseQueries,
    );
    expect(context.claims.size).toBe(0);
  },
);

const eventSchema = "ga4_example_com";
const syncEvent: {
  event: "warehouseSync";
  sourceId: string;
  sourceType: string;
  syncedAt: string;
  schema?: string;
  tables?: string[];
} = {
  event: "warehouseSync",
  sourceId: "src_analytics",
  sourceType: "google_analytics_4",
  syncedAt: "2026-12-10T12:00:00.000Z",
};

async function seedSyncBoard(
  context: ReturnType<typeof fixture>,
  id: string,
  dates = window,
  schema = eventSchema,
) {
  await withFixtureStepContext(context, () =>
    persistBoard({ config: { ...config, schema, groupBy: undefined } }, id),
  );
  const savedSelection = { id, ...dates };
  await board.invoke(savedSelection, context);
  return savedSelection;
}

function syncFixture(warm = true) {
  return fixture(warm, "2026-12-10T11:00:00.000Z", eventSchema);
}

function deliver(context: ReturnType<typeof fixture>, event = syncEvent) {
  return context.transaction((sql) =>
    warehouseSyncAction.handler(event, { ...context, sql }),
  );
}

it("refreshes a dependent saved snapshot and its catalog, then serves them without warehouse reads", async () => {
  const context = syncFixture();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(context.asOf);
  const saved = await seedSyncBoard(context, "analytics-board").finally(() =>
    vi.useRealTimers(),
  );
  context.fields.set("stripe/charge", [sourceColumns, context.asOf]);
  const warehouse = context.tools.warehouse.query;
  warehouse.mockClear();

  expect(await deliver(context)).toEqual({
    refreshedBoards: 1,
    skipped: 0,
    catalog: 2,
  });
  expect(warehouse).toHaveBeenCalledTimes(4);
  expect(
    warehouse.mock.calls.map(([request]) => request.params?.schema),
  ).not.toContain("stripe");
  warehouse.mockClear();

  const result = await board.invoke(saved, context);
  expect(result).toMatchObject({ status: "ready", stale: false });
  if (!("asOf" in result)) throw new Error("Missing snapshot timestamp");
  expect(Date.parse(result.asOf)).toBeGreaterThan(
    Date.parse(syncEvent.syncedAt),
  );
  const refreshedSources = await sources.invoke({}, context);
  expect(refreshedSources).not.toMatchObject({ asOf: context.asOf });
  const refreshedColumns = await columns.invoke(
    { schema: eventSchema, table: "orders" },
    context,
  );
  expect(refreshedColumns).not.toMatchObject({ asOf: context.asOf });
  expect(warehouse).not.toHaveBeenCalled();
});

it("does zero warehouse work on replay, even after skipping a leased board", async () => {
  const context = syncFixture();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(context.asOf);
  const saved = await seedSyncBoard(context, "held-board").finally(() =>
    vi.useRealTimers(),
  );
  const key = JSON.stringify([
    "board",
    "saved",
    saved.id,
    saved.start,
    saved.end,
  ]);
  context.claims.set(key, "active-refresh");
  const warehouse = context.tools.warehouse.query;
  warehouse.mockClear();

  expect(await deliver(context)).toEqual({
    refreshedBoards: 0,
    skipped: 1,
    catalog: 2,
  });
  expect(warehouse).toHaveBeenCalledTimes(2);
  expect(context.claims.get(key)).toBe("active-refresh");
  context.claims.delete(key);
  warehouse.mockClear();
  expect(await deliver(context)).toEqual({
    refreshedBoards: 0,
    skipped: 0,
    catalog: 0,
  });
  expect(warehouse).not.toHaveBeenCalled();
});

it("matches the event's schema exactly when the platform sends one", async () => {
  const context = syncFixture();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(context.asOf);
  await seedSyncBoard(context, "analytics-board").finally(() =>
    vi.useRealTimers(),
  );
  const warehouse = context.tools.warehouse.query;
  warehouse.mockClear();

  expect(
    await deliver(context, {
      ...syncEvent,
      sourceId: "src_other_property",
      schema: "ga4_other_property",
      tables: ["events"],
    }),
  ).toEqual({ refreshedBoards: 0, skipped: 0, catalog: 0 });
  expect(warehouse).not.toHaveBeenCalled();

  expect(
    await deliver(context, {
      ...syncEvent,
      sourceType: "custom_import",
      schema: eventSchema,
      tables: [],
    }),
  ).toMatchObject({ refreshedBoards: 1, skipped: 0 });
});

it("does zero warehouse work for an unrelated or unknown source type", async () => {
  const context = syncFixture();
  await seedSyncBoard(context, "analytics-board");
  const warehouse = context.tools.warehouse.query;
  warehouse.mockClear();

  for (const sourceType of ["stripe", "unknown_type"]) {
    expect(
      await deliver(context, {
        ...syncEvent,
        sourceId: sourceType,
        sourceType,
      }),
    ).toEqual({ refreshedBoards: 0, skipped: 0, catalog: 0 });
  }
  expect(warehouse).not.toHaveBeenCalled();
});

it.each([syncEvent.syncedAt, "2026-12-10T12:00:01.000Z"])(
  "leaves a snapshot materialized at %s alone",
  async (asOf) => {
    const context = syncFixture(false);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(asOf);
    await seedSyncBoard(context, "analytics-board").finally(() =>
      vi.useRealTimers(),
    );
    const warehouse = context.tools.warehouse.query;
    warehouse.mockClear();

    expect(await deliver(context)).toEqual({
      refreshedBoards: 0,
      skipped: 0,
      catalog: 0,
    });
    expect(warehouse).not.toHaveBeenCalled();
  },
);

it("refreshes only the 20 most recently updated dependent boards", async () => {
  const context = syncFixture(false);
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    for (let index = 0; index < 21; index++) {
      vi.setSystemTime(Date.parse(context.asOf) + index * 1000);
      await seedSyncBoard(context, `board-${index}`);
    }
    await board.invoke(
      {
        ...window,
        config: { ...config, schema: eventSchema, groupBy: undefined },
      },
      context,
    );
    await withFixtureStepContext(context, () =>
      persistBoard(
        { config: { ...config, schema: eventSchema } },
        "never-read",
      ),
    );
    vi.setSystemTime("2026-12-10T12:00:01.000Z");
    const warehouse = context.tools.warehouse.query;
    warehouse.mockClear();

    expect(await deliver(context)).toEqual({
      refreshedBoards: 20,
      skipped: 1,
      catalog: 0,
    });
    expect(warehouse).toHaveBeenCalledTimes(40);
    await expect(
      board.invoke({ id: "board-0", ...window }, context),
    ).resolves.toMatchObject({ asOf: context.asOf });
    await expect(
      board.invoke({ id: "board-1", ...window }, context),
    ).resolves.toMatchObject({ asOf: "2026-12-10T12:00:01.000Z" });
  } finally {
    vi.useRealTimers();
  }
});

it("subscribes a private action to every warehouse source type", () => {
  expect(warehouseSyncOptions.on.warehouseSync).toEqual(["*"]);
  expect(warehouseSyncAction.kind).toBe("action");
  expect(warehouseSyncOptions).not.toHaveProperty("public");
});
