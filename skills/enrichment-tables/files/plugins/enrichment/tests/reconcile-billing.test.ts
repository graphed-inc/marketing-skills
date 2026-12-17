import { AsyncLocalStorage } from "node:async_hooks";
import type { ToolStatus, WarehouseValue } from "@graphed/cloud-sdk";
import { expect, it, vi } from "vitest";
import { reconcileBilling } from "../workflows/reconcile-billing.js";

it("re-reads estimated charges and preserves estimates when no final charge is available", async () => {
  const billed: WarehouseValue[][] = [];
  const sql = async (
    strings: TemplateStringsArray,
    ...values: WarehouseValue[]
  ) => {
    const statement = strings.join("?");
    if (statement.includes("workflow.workflow_runs")) return [];
    if (statement.trimStart().startsWith("SELECT")) {
      expect(statement).toContain("run_id = ? AND estimated");
      expect(statement).toContain("SELECT attempt_key AS id");
      expect(values).toEqual(["workflow"]);
      return ["pending", "unavailable", "zero", "settled"].map((id) => ({
        id,
        toolRunId: id,
        billedMicros: "2162",
      }));
    }
    if (statement.includes("estimated = false")) {
      expect(statement).toContain("AND estimated");
      expect(statement).toContain('UPDATE "enrichment".cells');
      expect(statement).toContain("cell.run_id = settled.run_id");
      expect(statement).toContain("WHERE attempt_key = ?");
      billed.push(values);
    }
    return [];
  };
  const run = (id: string) => ({
    async status(): Promise<ToolStatus> {
      if (id === "unavailable") throw new Error("Status unavailable");
      return {
        status: "ready",
        run: id,
        output: null,
        billedMicros: id === "pending" ? null : id === "zero" ? 0 : 2400,
      };
    },
  });
  const log = { warn: vi.fn() };
  const storage = Reflect.get(
    globalThis,
    Symbol.for("WORKFLOW_STEP_CONTEXT_STORAGE"),
  );
  if (!(storage instanceof AsyncLocalStorage))
    throw new Error("Missing step context");
  const contextKey = Symbol.for("graphed.workflow.context");
  const original = Reflect.get(globalThis, contextKey);
  const context = { sql, tools: { run }, log };
  try {
    Reflect.set(
      globalThis,
      contextKey,
      (callback: (value: typeof context) => Promise<void>) => callback(context),
    );
    await storage.run(
      { workflowMetadata: { workflowRunId: "workflow" } },
      reconcileBilling,
    );
    expect(billed).toEqual([
      [0, "zero", 0, "2162"],
      [2400, "settled", 2400, "2162"],
    ]);
    expect(log.warn).toHaveBeenCalledWith(
      "Could not read billing for tool run",
      "unavailable",
      new Error("Status unavailable"),
    );
  } finally {
    Reflect.set(globalThis, contextKey, original);
  }
});
