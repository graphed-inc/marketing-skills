import { expectStructuralSchema } from "./structural-schema.js";
import type { LlmRequest } from "@graphed/cloud-sdk";
import { drizzle } from "drizzle-orm/pg-proxy";
import { expect, it, vi } from "vitest";
import {
  suggestionEstimate,
  suggestionFingerprint,
  suggestionRequest,
} from "../suggestions.js";
import { discoverCatalog } from "../warehouse.js";
import { suggestBoards } from "../workflows/suggest.js";

it("reserves the bounded suggestion and keeps its charge when reading fails", async () => {
  const warehouse = {
    query: async () => ({
      columns: [],
      rows: [{ table_name: "orders", column_name: "day", data_type: "Date" }],
    }),
  };
  const fingerprint = suggestionFingerprint(
    await discoverCatalog(warehouse, "sales"),
  );
  const state = {
    step: "suggest",
    pending: "attempt",
    values: { schema: "sales", fingerprint },
  };
  const writes: object[] = [];
  const db = drizzle(async (statement, params) => {
    if (statement.startsWith("select"))
      return { rows: [["workspace", state, null]] };
    if (statement.includes('"tool_calls"')) writes.push(params);
    return { rows: [] };
  });
  const log = { warn: vi.fn() };
  const context = {
    db,
    sql: async () => [],
    tools: { warehouse },
    log,
    settings: { suggestions: true, defaultRange: 90 },
  };
  const contextKey = Symbol.for("graphed.workflow.context");
  const beforeContext = Reflect.get(globalThis, contextKey);
  const invoke = vi.fn<(request: LlmRequest) => Promise<never>>(async () => {
    expect(writes[0]).toEqual(
      expect.arrayContaining(["reserved", expect.any(Number), true]),
    );
    throw Object.assign(new Error("Tool result exceeded the size limit"), {
      name: "ToolResultTooLargeError",
      billedMicros: 120_000,
      run: "trn_fixture",
    });
  });
  try {
    const stepContext = {
      ...context,
      tools: { ...context.tools, llm: invoke },
    };
    Reflect.set(
      globalThis,
      contextKey,
      (callback: (value: typeof stepContext) => Promise<object>) =>
        callback(stepContext),
    );
    await expect(
      suggestBoards({ confirmed: true, attempt: "attempt", fingerprint }),
    ).rejects.toThrow(/trn_fixture, billed 12 credits/);
    expect(invoke).toHaveBeenCalledWith(
      expect.objectContaining({ maxTokens: 768 }),
    );
    expect(writes[1]).toEqual(
      expect.arrayContaining(["trn_fixture", 120_000, false, "failed"]),
    );
  } finally {
    Reflect.set(globalThis, contextKey, beforeContext);
  }
});

const board = {
  title: "Orders",
  schema: "sales",
  table: "orders",
  dateColumn: "day",
  measure: { kind: "count" },
  groupBy: null,
};

it.each([
  {
    name: "fails on a text-only board suggestion without repairing it",
    rows: [board],
    missingJson: true,
    usable: false,
    calls: 1,
  },
  {
    name: "keeps a strict board with null groupBy on the first reply",
    rows: [board],
    usable: true,
    calls: 1,
  },
  {
    name: "keeps a null-free board with a known breakdown",
    rows: [{ ...board, groupBy: "channel" }],
    usable: true,
    calls: 1,
  },
  {
    name: "keeps valid boards and warns after one mixed repair",
    rows: [
      board,
      board,
      { ...board, table: "invented" },
      { ...board, title: "" },
    ],
    usable: true,
    calls: 2,
  },
  {
    name: "keeps the validation error when the repair has no usable board",
    rows: [
      { ...board, table: "invented" },
      { ...board, title: "" },
    ],
    usable: false,
    calls: 2,
  },
])("$name", async ({ rows, usable, calls, missingJson }) => {
  const warehouse = {
    query: async () => ({
      columns: [],
      rows: [
        { table_name: "orders", column_name: "day", data_type: "Date" },
        { table_name: "orders", column_name: "channel", data_type: "String" },
      ],
    }),
  };
  const fingerprint = suggestionFingerprint(
    await discoverCatalog(warehouse, "sales"),
  );
  const db = drizzle(async (statement) => ({
    rows: statement.startsWith("select")
      ? [
          [
            "workspace",
            {
              step: "suggest",
              pending: "attempt",
              values: { schema: "sales", fingerprint },
            },
            null,
          ],
        ]
      : [],
  }));
  const context = {
    db,
    sql: async () => [],
    tools: { warehouse },
    settings: { suggestions: true, defaultRange: 90 },
  };
  const contextKey = Symbol.for("graphed.workflow.context");
  const beforeContext = Reflect.get(globalThis, contextKey);
  const invoke = vi
    .fn<(request: LlmRequest) => Promise<object>>()
    .mockResolvedValue({
      text: missingJson ? JSON.stringify(rows) : "garbage",
      ...(missingJson ? {} : { json: rows }),
      run: "trn_fixture",
      model: "openai/gpt-4o-mini",
      billedMicros: 1,
    });
  try {
    const stepContext = {
      ...context,
      tools: { ...context.tools, llm: invoke },
    };
    Reflect.set(
      globalThis,
      contextKey,
      (callback: (value: typeof stepContext) => Promise<object>) =>
        callback(stepContext),
    );
    const result = suggestBoards({
      confirmed: true,
      attempt: "attempt",
      fingerprint,
    });
    if (usable) {
      const reply = await result;
      expect(reply).toEqual({
        suggestions: [expect.objectContaining({ title: board.title })],
        warning: calls === 2 ? expect.stringContaining("Dropped 3") : "",
      });
      expect(reply.suggestions[0]?.groupBy).toBe(rows[0]?.groupBy ?? undefined);
    } else if (missingJson) {
      await expect(result).rejects.toThrow(
        "This Graphed platform does not support reply schemas yet, so board suggestions cannot run. Ask for the platform update, then retry.",
      );
    } else {
      await expect(result).rejects.toThrow("Invalid board suggestions:");
    }
    expect(invoke).toHaveBeenCalledTimes(calls);
    for (const [request] of invoke.mock.calls)
      expectStructuralSchema(request.schema);
  } finally {
    Reflect.set(globalThis, contextKey, beforeContext);
  }
});

it("fits a wide warehouse and a repair into the gateway limit", async () => {
  const tables = Array.from({ length: 8 }, (_, i) => `orders_${i}`);
  const wideRows = tables.flatMap((table_name) => [
    ...Array.from({ length: 48 }, (_, i) => ({
      table_name,
      column_name: `description_${i}_${"x".repeat(120)}`,
      data_type: "String",
    })),
    { table_name, column_name: "day", data_type: "Date" },
    { table_name, column_name: "total", data_type: "Int64" },
  ]);
  const warehouse = { query: async () => ({ columns: [], rows: wideRows }) };
  const catalog = await discoverCatalog(warehouse, "sales");
  const approved = suggestionRequest(catalog);
  const fingerprint = suggestionFingerprint(catalog);
  const boardForLastTable = {
    ...board,
    table: "orders_7",
    measure: { kind: "sum", column: "total" },
  };
  const requests: LlmRequest[] = [];
  const db = drizzle(async (statement) => ({
    rows: statement.startsWith("select")
      ? [
          [
            "workspace",
            {
              step: "suggest",
              pending: "attempt",
              values: { schema: "sales", fingerprint },
            },
            null,
          ],
        ]
      : [],
  }));
  const context = {
    db,
    sql: async () => [],
    settings: { suggestions: true, defaultRange: 90 },
    tools: {
      warehouse,
      async llm(request: LlmRequest) {
        requests.push(request);
        const characters = request.messages.reduce(
          (total, { content }) =>
            total + (typeof content === "string" ? content.length : 0),
          0,
        );
        if (characters > 32_000)
          throw new Error(`Gateway rejected ${characters} characters`);
        return {
          json:
            requests.length === 1
              ? [{ invalid: "x".repeat(32_000) }]
              : [boardForLastTable],
          model: request.model,
          run: "trn_fixture",
          billedMicros: 1,
        };
      },
    },
  };
  const key = Symbol.for("graphed.workflow.context");
  const original = Reflect.get(globalThis, key);
  try {
    Reflect.set(
      globalThis,
      key,
      (callback: (value: typeof context) => Promise<object>) =>
        callback(context),
    );
    await expect(
      suggestBoards({ confirmed: true, attempt: "attempt", fingerprint }),
    ).resolves.toMatchObject({
      suggestions: [expect.objectContaining({ table: "orders_7" })],
    });
    expect(requests).toHaveLength(2);
    expect(requests[0]?.messages).toEqual(approved.messages);
    expect(requests[1]?.messages.slice(0, 2)).toEqual(approved.messages);
    const content = approved.messages[1]?.content;
    const bounded =
      typeof content === "string"
        ? (JSON.parse(content) as typeof catalog)
        : [];
    expect(bounded.map(({ table }) => table)).toEqual(tables);
    for (const { columns } of bounded) {
      expect(columns.length).toBeGreaterThan(2);
      expect(columns.length).toBeLessThan(50);
      expect(columns.map(({ name }) => name)).toEqual(
        expect.arrayContaining(["day", "total"]),
      );
    }
    expect(
      Math.max(...bounded.map(({ columns }) => columns.length)) -
        Math.min(...bounded.map(({ columns }) => columns.length)),
    ).toBeLessThanOrEqual(1);
    expect(suggestionFingerprint(bounded)).toBe(fingerprint);
    expect(suggestionEstimate(bounded)).toEqual(suggestionEstimate(catalog));
  } finally {
    Reflect.set(globalThis, key, original);
  }
});
