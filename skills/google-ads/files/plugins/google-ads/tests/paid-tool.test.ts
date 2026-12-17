import { expectStructuralSchema } from "./structural-schema.js";
import { judgmentRequest } from "../classify.js";
import type { LlmRequest } from "@graphed/cloud-sdk";
import { drizzle } from "drizzle-orm/pg-proxy";
import { expect, it, vi } from "vitest";
import { settings } from "../settings-shared.js";
import { runPaid } from "../workflows/paid.js";

it("bounds keyword history and keeps the reservation when reading fails", async () => {
  const events: { statement: string; params: object }[] = [];
  const db = drizzle(async (statement, params) => {
    events.push({ statement, params });
    return { rows: [] };
  });
  const context = {
    db: Object.assign(db, {
      transaction: (run: (tx: typeof db) => Promise<object>) => run(db),
    }),
    settings: settings.parse({}),
  };
  const contextKey = Symbol.for("graphed.workflow.context");
  const beforeContext = Reflect.get(globalThis, contextKey);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-13T00:00:00Z"));
  const invoke = vi.fn<(tool: string, input: object) => Promise<never>>(
    async () => {
      expect(
        events.find(({ statement }) => statement.startsWith("insert"))?.params,
      ).toEqual(expect.arrayContaining([103_500, "reserved"]));
      throw {
        name: "ToolResultTooLargeError",
        billedMicros: 120_000,
        run: "trn_fixture",
      };
    },
  );
  try {
    const stepContext = { ...context, tools: { call: invoke } };
    Reflect.set(
      globalThis,
      contextKey,
      (callback: (value: typeof stepContext) => Promise<object>) => {
        if (events.some(({ statement }) => statement.startsWith("insert")))
          vi.setSystemTime(new Date("2027-01-13T00:00:00Z"));
        return callback(stepContext);
      },
    );
    await expect(
      runPaid("workflow", "attempt", {
        kind: "keywords",
        target: "example.com",
      }),
    ).resolves.toMatchObject({
      ok: false,
      message: expect.stringContaining("trn_fixture, billed 12 credits"),
    });
    expect.soft(invoke).toHaveBeenCalledWith(
      "dataforseo:google_ads.keywords_for_site.live",
      expect.objectContaining({
        date_from: "2026-10-01",
        date_to: "2026-11-30",
      }),
    );
    expect(
      events.find(({ statement }) => statement.startsWith("update"))?.params,
    ).toEqual(
      expect.arrayContaining([null, "trn_fixture", 120_000, false, "failed"]),
    );
  } finally {
    vi.useRealTimers();
    Reflect.set(globalThis, contextKey, beforeContext);
  }
});

const judgment = (term: string) => ({ term, kind: "relevant", confidence: 1 });

it.each([
  {
    name: "fails on a text-only classification without repairing it",
    first: [judgment("one")],
    missingJson: true,
    repaired: null,
    expected: [],
  },
  {
    name: "uses json from a single successful response",
    first: [judgment("one")],
    repaired: null,
    expected: [judgment("one")],
  },
  {
    name: "keeps every null-free classification in a strict reply",
    first: [judgment("one"), { ...judgment("two"), confidence: 0 }],
    repaired: null,
    expected: [judgment("one"), { ...judgment("two"), confidence: 0 }],
  },
  {
    name: "keeps valid classifications and warns after a full repair",
    first: [judgment("outside")],
    repaired: [
      judgment("two"),
      judgment("two"),
      judgment("outside"),
      { ...judgment("two"), confidence: 3 },
    ],
    expected: [judgment("two")],
  },
  {
    name: "keeps original rows and valid classifications after a narrow repair",
    first: [
      judgment("one"),
      judgment("one"),
      { ...judgment("two"), confidence: 3 },
    ],
    repaired: [
      judgment("two"),
      judgment("two"),
      { ...judgment("two"), confidence: 3 },
    ],
    expected: [judgment("one"), judgment("two")],
  },
  {
    name: "keeps the classification error when a full repair has no usable rows",
    first: [judgment("outside")],
    repaired: [judgment("outside"), { ...judgment("two"), confidence: 3 }],
    expected: [],
  },
  {
    name: "keeps the original valid rows when a narrow repair has no usable rows",
    first: [judgment("one"), { ...judgment("two"), confidence: 3 }],
    repaired: [judgment("outside"), { ...judgment("two"), confidence: 3 }],
    expected: [judgment("one")],
  },
])("$name", async ({ first, repaired, expected, missingJson }) => {
  const db = drizzle(async () => ({ rows: [] }));
  const context = {
    db: Object.assign(db, {
      transaction: (run: (tx: typeof db) => Promise<object>) => run(db),
    }),
    settings: settings.parse({}),
  };
  const contextKey = Symbol.for("graphed.workflow.context");
  const beforeContext = Reflect.get(globalThis, contextKey);
  const invoke = vi
    .fn<(request: LlmRequest) => Promise<object>>()
    .mockResolvedValueOnce({
      text: missingJson ? JSON.stringify(first) : "garbage",
      model: "fixture",
      ...(missingJson ? {} : { json: first }),
      run: "first",
      billedMicros: 1,
    })
    .mockResolvedValueOnce({
      text: "garbage",
      json: repaired,
      run: "repair",
      billedMicros: 1,
    });
  try {
    const stepContext = { ...context, tools: { llm: invoke } };
    Reflect.set(
      globalThis,
      contextKey,
      (callback: (value: typeof stepContext) => Promise<object>) =>
        callback(stepContext),
    );
    const result = await runPaid(
      "workflow",
      "attempt",
      {
        kind: "review",
        input: judgmentRequest(settings.parse({}), ["one", "two"]),
      },
      ["one", "two"],
    );
    for (const [request] of invoke.mock.calls)
      expectStructuralSchema(request.schema);
    expect(invoke).toHaveBeenCalledTimes(repaired ? 2 : 1);
    if (missingJson) {
      expect(result).toEqual({
        ok: false,
        message: "This Graphed platform does not support reply schemas yet, so search term classification cannot run. Ask for the platform update, then retry.",
      });
    } else if (expected.length) {
      expect(result).toEqual({
        ok: true,
        output: expected,
        ...(repaired ? { warning: expect.stringContaining("Dropped") } : {}),
      });
    } else {
      expect(result).toMatchObject({
        ok: false,
        message: expect.stringContaining(
          "Invalid search term classifications:",
        ),
      });
    }
  } finally {
    Reflect.set(globalThis, contextKey, beforeContext);
  }
});
