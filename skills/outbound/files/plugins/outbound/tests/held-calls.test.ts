import { AsyncLocalStorage } from "node:async_hooks";
import type { ToolStatus, WarehouseValue } from "@graphed/cloud-sdk";
import { drizzle } from "drizzle-orm/pg-proxy";
import { expect, it, vi } from "vitest";
import { savePendingRun, settleEndedRuns } from "../workflows/held-calls.js";
import { draftOne } from "../workflows/draft.js";
import { settings } from "../settings-shared.js";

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
  let settled = false;
  const config = settings.parse({ dailyCreditLimit: 1 });
  const db = drizzle(async (statement) => {
    if (statement.includes('from "outbound"."setup"'))
      return { rows: [["workspace", "done", config, null]] };
    return { rows: statement.includes("sum(") ? [[settled ? 0 : 10_000]] : [] };
  });
  const llm = vi.fn(async () => ({
    text: "# Sample playbook\n\nOnly use the details included above.",
    model: "openai/gpt-4o-mini",
    run: "trn_new",
    billedMicros: 100,
  }));
  const run = () => ({
    async status(): Promise<ToolStatus> {
      settled = true;
      return { status: "ready", run: "held", output: null, billedMicros: 0 };
    },
  });
  const { result } = await inStep(
    [{ id: "held", toolRunId: "held" }],
    () =>
      draftOne({
        kind: "starter",
        copy: "This is the campaign copy.",
        confirmed: true,
        attempt: "attempt",
      }),
    { db, settings: config, tools: { llm, run } },
  );
  expect(result.action).toBe("starter");
  expect(llm).toHaveBeenCalledTimes(1);
});

it.each([
  { name: "starts over a draft whose run was cancelled", running: false },
  { name: "leaves a draft another run is writing", running: true },
])("$name", async ({ running }) => {
  const config = settings.parse({});
  const renamed: string[] = [];
  let reserved = ["reply:m", "other", "c", "llm:reply", "reserved", 100];
  const at = "2026-12-15T00:00:00Z";
  const db = drizzle(async (statement, params) => {
    const rows = () => {
      if (statement.startsWith('update "outbound"."tool_calls" set "id"')) {
        renamed.push(...params.map(String));
        reserved = [];
      }
      if (!statement.startsWith("select")) return [];
      if (statement.includes('from "outbound"."setup"'))
        return [["workspace", "done", config, at]];
      if (statement.includes('from "outbound"."campaigns"'))
        return [["c", "Campaign", {}, null, "draft", true, 10, at]];
      if (statement.includes('from "outbound"."playbooks"'))
        return [["c", 1, "Reply only using the facts in this playbook.", at]];
      if (
        statement.startsWith('select "id"') &&
        statement.includes('from "outbound"."messages"')
      )
        return [
          [
            "m",
            "c",
            "t",
            null,
            "a@b.test",
            "us@b.test",
            "a@b.test",
            "Hello",
            "How does it work?",
            "inbound",
            false,
            null,
            at,
          ],
        ];
      if (
        statement.startsWith('select "id"') &&
        statement.includes('from "outbound"."tool_calls"') &&
        reserved.length
      )
        return [[...reserved, null, true, null, null, at]];
      return [];
    };
    return { rows: rows() };
  });
  const llm = vi.fn(async () => ({
    text: "",
    json: {
      action: "reply",
      reasoning: "They asked a question.",
      deal_status: "negotiating",
      reply_subject: "Hello",
      reply_body: "Here is how it works.",
      escalation_reason: null,
      summary_for_owner: null,
    },
    model: "openai/gpt-4o-mini",
    run: "trn_new",
    billedMicros: 100,
  }));
  const sql = async () => (running ? [{ id: "other" }] : []);
  const { result } = await inStep(
    [],
    () => draftOne({ threadId: "t", scheduled: false }),
    { db, sql, settings: config, tools: { llm } },
  );
  expect(llm).toHaveBeenCalledTimes(running ? 0 : 1);
  expect(result.action).toBe(running ? "reserved" : "reply");
  // The cancelled attempt keeps its row, so its cost still counts.
  expect(renamed).toEqual(
    running
      ? []
      : ["reply:m", "reply:m:ended:other", "reply:m", "reply:m:repair"],
  );
});
