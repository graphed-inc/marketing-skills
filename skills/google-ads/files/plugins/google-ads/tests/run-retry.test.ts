import { AsyncLocalStorage } from "node:async_hooks";
import type { WarehouseValue } from "@graphed/cloud-sdk";
import { drizzle } from "drizzle-orm/pg-proxy";
import { expect, it } from "vitest";
import { settings } from "../settings-shared.js";
import { runResearch } from "../workflows/research.js";
import { runDailyReview, runReview } from "../workflows/review.js";

async function withRuns<Context, Result>(
  context: Context,
  test: (
    run: <T>(id: string, task: () => Promise<T>) => Promise<T>,
  ) => Promise<Result>,
) {
  const storage = Reflect.get(
    globalThis,
    Symbol.for("WORKFLOW_STEP_CONTEXT_STORAGE"),
  );
  if (!(storage instanceof AsyncLocalStorage))
    throw new Error("Missing step context");
  const key = Symbol.for("graphed.workflow.context");
  const original = Reflect.get(globalThis, key);
  Reflect.set(
    globalThis,
    key,
    (callback: (value: Context) => Promise<object>) => callback(context),
  );
  try {
    return await test((id, task) =>
      storage.run({ workflowMetadata: { workflowRunId: id } }, task),
    );
  } finally {
    Reflect.set(globalThis, key, original);
  }
}

const config = settings.parse({
  customerId: "10",
  warehouseSchema: "google_ads_fixture",
  dailyReview: true,
  campaigns: { testing: "1", winners: "2", brand: "3" },
});

function reviewFixture() {
  const rows = new Map<string, { id: string; status: string }>();
  const workflows = new Map<string, string>();
  const db = drizzle(async (statement, params) => {
    if (statement.includes('"setup"'))
      return { rows: [["workspace", "done", config, null]] };
    if (statement.startsWith('insert into "google-ads"."reviews"')) {
      const [id, attempt] = params.map(String);
      if (!id || !attempt || rows.has(attempt)) return { rows: [] };
      rows.set(attempt, { id, status: "running" });
      return { rows: [[id]] };
    }
    if (statement.startsWith('update "google-ads"."reviews"')) {
      const row = [...rows.values()].find(({ id }) => params.includes(id));
      if (row) row.status = params.includes("failed") ? "failed" : "completed";
    }
    return { rows: [] };
  });
  let unavailable = true;
  const context = {
    db: Object.assign(db, {
      transaction: (task: (tx: typeof db) => Promise<object>) => task(db),
    }),
    sql: async (
      strings: TemplateStringsArray,
      key?: string,
      ...terminal: string[]
    ) => {
      if (
        !strings[0]?.trimStart().startsWith('UPDATE "google-ads".reviews') ||
        !key
      )
        return [];
      const row = rows.get(key);
      if (
        !row ||
        row.status === "completed" ||
        !terminal.includes(workflows.get(row.id) ?? "")
      )
        return [];
      rows.delete(key);
      rows.set(`${key}:${row.id}`, { id: row.id, status: "failed" });
      return [];
    },
    settings: config,
    tools: {
      warehouse: {
        async query() {
          if (unavailable) throw new Error("Warehouse unavailable");
          return { columns: [], rows: [] };
        },
      },
    },
  };
  return {
    rows,
    workflows,
    context,
    restoreWarehouse: () => {
      unavailable = false;
    },
  };
}

it.each(["failed", "cancelled"])(
  "claims a new review attempt after a %s review",
  async (status) => {
    const { context, rows, restoreWarehouse } = reviewFixture();
    await withRuns(context, async (run) => {
      if (status === "failed") {
        await expect(
          run("first", () => runReview({ ai: false, attempt: "old" })),
        ).rejects.toThrow("Warehouse unavailable");
        expect(rows.get("old")?.status).toBe("failed");
      } else {
        rows.set("old", { id: "first", status: "running" });
      }
      restoreWarehouse();
      await expect(
        run("second", () => runReview({ ai: false, attempt: "new" })),
      ).resolves.toMatchObject({ id: "second" });
      expect(rows.get("new")?.status).toBe("completed");
    });
  },
);

it.each(["failed", "cancelled"])(
  "reserves new keyword research after a %s run",
  async (status) => {
    const reservations = new Map<string, string>();
    const db = drizzle(async (statement, params) => {
      if (statement.includes('"setup"'))
        return { rows: [["workspace", "done", config, null]] };
      if (statement.startsWith('insert into "google-ads"."tool_calls"')) {
        const id = String(params[0]);
        if (reservations.has(id)) throw new Error("Duplicate reservation");
        reservations.set(id, "reserved");
      }
      if (statement.startsWith('update "google-ads"."tool_calls"')) {
        const id = params.find((param) => reservations.has(String(param)));
        if (typeof id === "string")
          reservations.set(
            id,
            params.includes("failed") ? "failed" : "completed",
          );
      }
      return { rows: [] };
    });
    let unavailable = true;
    const context = {
      db: Object.assign(db, {
        transaction: (task: (tx: typeof db) => Promise<object>) => task(db),
      }),
      settings: config,
      sql: async () => [],
      tools: {
        async call(): Promise<{
          output: WarehouseValue;
          run: string;
          billedMicros: number;
        }> {
          if (unavailable) throw new Error("Provider unavailable");
          return {
            output: [{ keyword: "new terms", search_volume: 100 }],
            run: "tool",
            billedMicros: 100,
          };
        },
      },
    };
    await withRuns(context, async (run) => {
      const target = "example.com";
      if (status === "failed") {
        await expect(
          run("first", () => runResearch({ attempt: "old", target })),
        ).rejects.toThrow("The provider request failed.");
        expect(reservations.get("keywords:old")).toBe("failed");
      } else {
        reservations.set("keywords:old", "reserved");
      }
      unavailable = false;
      await expect(
        run("second", () => runResearch({ attempt: "new", target })),
      ).resolves.toEqual([{ term: "new terms", volume: 100 }]);
      expect(reservations.get("keywords:new")).toBe("completed");
    });
  },
);

it.each([
  { status: "cancelled", review: "running", retry: true },
  { status: "failed", review: "failed", retry: true },
  { status: "completed", review: "running", retry: true },
  { status: "running", review: "running", retry: false },
  { status: "completed", review: "completed", retry: false },
])(
  "only replaces an unfinished daily review after its workflow ends ($status, $review)",
  async ({ status, review, retry }) => {
    const { context, rows, workflows, restoreWarehouse } = reviewFixture();
    const key = "daily:" + new Date().toISOString().slice(0, 10);
    rows.set(key, { id: "first", status: review });
    workflows.set("first", status);
    restoreWarehouse();
    await withRuns(context, async (run) => {
      if (retry) {
        await expect(run("second", runDailyReview)).resolves.toMatchObject({
          id: "second",
        });
        expect(rows.get(key)).toEqual({ id: "second", status: "completed" });
        expect(rows.get(key + ":first")).toEqual({
          id: "first",
          status: "failed",
        });
      } else {
        await expect(run("second", runDailyReview)).resolves.toEqual({
          skipped: true,
        });
        expect(rows.get(key)).toEqual({ id: "first", status: review });
      }
    });
  },
);
