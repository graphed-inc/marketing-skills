import { AsyncLocalStorage } from "node:async_hooks";
import type { ToolStatus, WarehouseValue } from "@graphed/cloud-sdk";
import { drizzle } from "drizzle-orm/pg-proxy";
import { expect, it, vi } from "vitest";
import { savePendingRun, settleEndedRuns } from "../workflows/held-calls.js";
import { paidReader } from "../workflows/paid-tools.js";
import { toolIds } from "../sources.js";

type Held = { id: string; toolRunId: string | null };

/** Runs `work` in a step whose database holds these calls of ended runs. */
async function inStep<T>(
  held: Held[],
  work: () => Promise<T>,
  extra: object = {},
) {
  const writes: { statement: string; values: WarehouseValue[] }[] = [];
  const sql = async (
    strings: TemplateStringsArray,
    ...values: WarehouseValue[]
  ) => {
    const statement = strings.join("?");
    if (statement.includes("workflow.workflow_runs"))
      return statement.includes("tool_calls")
        ? held.slice(0, Number(/LIMIT (\d+)/.exec(statement)?.[1] ?? Infinity))
        : [];
    if (/\bUPDATE\b/.test(statement)) writes.push({ statement, values });
    return [];
  };
  const run = (id: string) => ({
    async status(): Promise<ToolStatus> {
      if (id === "unavailable") throw new Error("Status unavailable");
      if (id === "pending") return { status: "pending", run: id };
      if (id === "failed") return { status: "failed", run: id, error: "No" };
      return {
        status: "ready",
        run: id,
        output: null,
        billedMicros: id === "unpriced" ? null : 2400,
      };
    },
  });
  const context = {
    sql,
    tools: { run },
    log: { warn: vi.fn(), info: vi.fn() },
    ...extra,
  };
  const storage = Reflect.get(
    globalThis,
    Symbol.for("WORKFLOW_STEP_CONTEXT_STORAGE"),
  );
  if (!(storage instanceof AsyncLocalStorage))
    throw new Error("Missing step context");
  const contextKey = Symbol.for("graphed.workflow.context");
  const original = Reflect.get(globalThis, contextKey);
  try {
    Reflect.set(
      globalThis,
      contextKey,
      (callback: (value: typeof context) => Promise<object>) =>
        callback(context),
    );
    const result = await storage.run(
      { workflowMetadata: { workflowRunId: "workflow" } },
      work,
    );
    return { result, writes };
  } finally {
    Reflect.set(globalThis, contextKey, original);
  }
}

it("saves a slow call's run before its step suspends", async () => {
  const pending = Object.assign(new Error("Still running"), {
    name: "ToolPendingError",
    run: "trn_slow",
  });
  const { writes } = await inStep([], () =>
    expect(savePendingRun("call", () => Promise.reject(pending))).rejects.toBe(
      pending,
    ),
  );
  expect(writes).toHaveLength(1);
  expect(writes[0]?.values).toEqual(["trn_slow", "call"]);

  const failed = new Error("Provider failed");
  const other = await inStep([], () =>
    expect(savePendingRun("call", () => Promise.reject(failed))).rejects.toBe(
      failed,
    ),
  );
  expect(other.writes).toEqual([]);
});

it("settles the calls of ended runs and waits for unfinished charges", async () => {
  const held = [
    "priced",
    "pending",
    "unpriced",
    "unavailable",
    "failed",
    null,
  ].map((toolRunId) => ({ id: `call:${toolRunId}`, toolRunId }));
  const { writes } = await inStep(held, settleEndedRuns);
  expect(writes.map(({ values }) => values)).toEqual([
    [false, 2400, "call:priced"],
    [true, null, "call:failed"],
    [true, null, "call:null"],
  ]);
  for (const { statement } of writes)
    expect(statement).toContain("status = 'reserved'");
});

it("settles an older call behind many that can't be settled yet", async () => {
  const waiting = Array.from({ length: 45 }, (_, index) => ({
    id: `waiting:${index}`,
    toolRunId: ["pending", "unpriced", "unavailable"][index % 3] ?? null,
  }));
  const { writes } = await inStep(
    [...waiting, { id: "older", toolRunId: "priced" }],
    settleEndedRuns,
  );
  expect(writes.map(({ values }) => values)).toEqual([[false, 2400, "older"]]);
});

it("frees the budget a cancelled run still holds", async () => {
  const db = drizzle(async (statement) => ({
    rows:
      statement.includes('sum("tool_calls"."billed_micros")') ||
      statement.includes('sum("billed_micros")')
        ? [[toolIds.meta, "reserved", spent(), "1000000"]]
        : [],
  }));
  let settled = false;
  const spent = () => (settled ? "0" : null);
  const call = vi.fn(async () => ({
    output: { success: true },
    run: "trn_new",
    billedMicros: 2300,
  }));
  const run = () => ({
    async status(): Promise<ToolStatus> {
      settled = true;
      return { status: "ready", run: "held", output: null, billedMicros: 0 };
    },
  });
  await inStep(
    [{ id: "held", toolRunId: "held" }],
    () => paidReader("ads", 1)(toolIds.meta, { query: "shoes" }),
    { db, tools: { call, run } },
  );
  expect(call).toHaveBeenCalledTimes(1);
});
