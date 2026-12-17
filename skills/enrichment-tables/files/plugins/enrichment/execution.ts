import { readToolError } from "./tool-error.js";
import { z } from "zod";
import type { AppTools, PublicFetchResult, ToolRun } from "@graphed/cloud-sdk";
import {
  estimateRequestMicros,
  microsPerCredit,
  settleLlmCost,
} from "./ai-cost.js";
import type { Cell, Column, Json, JsonObject, Row } from "./model-shared.js";
import { applyCell, dependencyOrder, rowContext, type Plan } from "./plan.js";
import type { Authorization } from "./quote.js";
import { fixedToolCredits } from "./rates.js";
import { DailyLimitError, runCell } from "./runner.js";
import { display, isEmpty, type RowContext } from "./template-shared.js";

export type PaidRequest = {
  key: string;
  runId: string;
  tool: string;
  micros: number;
};
export type Settled = {
  key: string;
  result: Json;
  billedMicros: number | null;
  estimated: boolean;
  toolRunId: string | null;
  error: string | null;
};
export type Reservation =
  | { state: "reserved" | "budget" | "pending" }
  | { state: "settled"; result: Settled };

export type BudgetStore = {
  reserve(request: PaidRequest, limitMicros: number): Promise<Reservation>;
  settle(result: Settled): Promise<void>;
};
export type RunStore = BudgetStore & {
  identify(
    row: Row,
    column: Column,
    entries: [string, ReturnType<RowContext["get"]>][],
    planKey: string,
  ): Promise<{ hash: string; key: string }>;
  read(rowId: string, columnId: string): Promise<Cell | undefined>;
  write(cell: Cell): Promise<void>;
};
export type RunTools = {
  /** `attempt` is the key of the call's reservation. */
  call(tool: string, input: JsonObject, attempt: string): Promise<ToolRun>;
  llm(
    input: Parameters<AppTools["llm"]>[0],
    attempt: string,
  ): ReturnType<AppTools["llm"]>;
  publicFetch(url: string): Promise<PublicFetchResult>;
};

const modelOutput = z.object({
  text: z.string(),
  model: z.string(),
  json: z.json().optional(),
});

export async function paid(
  store: BudgetStore,
  request: PaidRequest,
  limitMicros: number,
  invoke: () => Promise<ToolRun>,
  validate?: (json: Json | undefined) => JsonObject,
) {
  const reserved = await store.reserve(request, limitMicros);
  if (reserved.state === "budget") throw new DailyLimitError();
  if (reserved.state === "pending")
    throw new Error("This tool attempt is already running.");
  if (reserved.state === "settled") return reserved.result;
  // The workflow SDK durably reattaches when its tool step is retried.
  const response = await invoke().then(
    ({ output, billedMicros, run }): Settled => ({
      key: request.key,
      result: output,
      ...settleLlmCost(billedMicros, request.micros),
      toolRunId: run,
      error: null,
    }),
    (error): Settled => {
      const failure = readToolError(
        error,
        request.tool,
        error instanceof Error
          ? error.message.slice(0, 500)
          : "Provider request failed",
      );
      return {
        key: request.key,
        result: null,
        ...settleLlmCost(failure.billedMicros, request.micros),
        toolRunId: failure.run,
        error: failure.message,
      };
    },
  );
  if (validate && !response.error) {
    try {
      validate(modelOutput.parse(response.result).json);
    } catch (error) {
      response.result = null;
      response.error =
        error instanceof Error
          ? error.message.slice(0, 500)
          : "Invalid model response";
    }
  }
  await store.settle(response);
  return response;
}

export function paidColumn(column: Column) {
  return (
    column.kind === "enrich" ||
    column.kind === "waterfall" ||
    column.kind === "ai"
  );
}

function terminal(status: Cell["status"]) {
  return (
    status === "done" ||
    status === "not-found" ||
    status === "error" ||
    status === "skipped-limit"
  );
}

export async function executeRows(
  plan: Plan,
  authorization: Authorization,
  limit: number,
  store: RunStore,
  tools: RunTools,
  runId = plan.key,
  limited = false,
) {
  const automatic = plan.mode === "auto";
  if (automatic !== (authorization.mode === "automatic"))
    throw new Error("The run is not authorized.");
  const targets = new Set(
    plan.targets.filter(
      (id) =>
        !automatic ||
        plan.columns.some((column) => column.id === id && column.autoUpdate),
    ),
  );
  const order = dependencyOrder(plan.columns, [...targets]);
  let done = 0;
  let skippedLimit = 0;
  for (const row of plan.rows) {
    const ctx = rowContext(row);
    for (const column of order) {
      const prior = await store.read(row.id, column.id);
      const { hash, key } = await store.identify(
        row,
        column,
        [...ctx],
        plan.key,
      );
      const target = targets.has(column.id);
      const filled = prior?.status === "done";
      const same =
        prior &&
        (prior.attemptKey === key || (automatic && prior.inputHash === hash));
      const blocked = automatic && paidColumn(column) && !column.autoUpdate;
      // Dependencies with a filled paid cell are reused. Manual reruns only replace their targets.
      const reuse =
        filled &&
        ((!target && paidColumn(column) && !automatic) ||
          (target && plan.mode === "empty") ||
          (!target && !paidColumn(column) && prior.inputHash === hash));
      if (
        reuse ||
        blocked ||
        (same &&
          terminal(prior.status) &&
          (prior.status !== "skipped-limit" || prior.attemptKey === key))
      ) {
        if (
          same &&
          prior.status === "skipped-limit" &&
          prior.attemptKey === key
        ) {
          limited = true;
          if (target) skippedLimit++;
        }
        applyCell(ctx, column, prior);
        continue;
      }
      let billed = 0;
      const base: Cell = {
        rowId: row.id,
        columnId: column.id,
        status: "queued",
        value: "",
        result: null,
        billedMicros: prior?.billedMicros ?? 0,
        runId,
        attemptKey: key,
        inputHash: hash,
        error: null,
      };
      const invoke = async (
        subkey: string,
        tool: string,
        micros: number,
        execute: (attempt: string) => Promise<ToolRun>,
        validate?: (json: Json | undefined) => JsonObject,
      ) => {
        const attempt = `${key}:${subkey}`;
        const result = await paid(
          store,
          { key: attempt, runId, tool, micros },
          Math.floor(limit * microsPerCredit),
          () => execute(attempt),
          validate,
        );
        billed += result.billedMicros ?? 0;
        return result;
      };
      let cell: Cell;
      if (limited) cell = { ...base, status: "skipped-limit" };
      else {
        await store.write({ ...base, status: "running" });
        try {
          const result = await runCell(column, ctx, {
            call: async (subkey, tool, input) => {
              const result = await invoke(
                subkey,
                tool,
                Math.ceil(fixedToolCredits(tool) * microsPerCredit),
                (attempt) => tools.call(tool, input, attempt),
              );
              if (result.error) throw new Error(result.error);
              return result.result;
            },
            llm: async (subkey, input, validate) => {
              const request = {
                ...input,
                idempotencyKey: `enrichment:${key}:${subkey}`,
              };
              const result = await invoke(
                subkey,
                `llm:${request.model ?? "openai/gpt-4o-mini"}`,
                estimateRequestMicros(request),
                async (attempt) => {
                  const { text, json, model, run, billedMicros } =
                    await tools.llm(request, attempt);
                  return {
                    output: {
                      text: request.schema ? "" : text,
                      model,
                      ...(json !== undefined ? { json } : {}),
                    },
                    run,
                    billedMicros,
                  };
                },
                validate,
              );
              if (result.error) throw new Error(result.error);
              return modelOutput.parse(result.result);
            },
            publicFetch: tools.publicFetch,
          });
          cell = {
            ...base,
            status: isEmpty(result.picked) ? "not-found" : "done",
            value: display(result.picked),
            result: result.result,
          };
        } catch (error) {
          limited = error instanceof DailyLimitError;
          cell = {
            ...base,
            status: limited ? "skipped-limit" : "error",
            error:
              error instanceof Error
                ? error.message.slice(0, 500)
                : "Cell failed",
          };
        }
      }
      cell.billedMicros += billed;
      await store.write(cell);
      applyCell(ctx, column, cell);
      if (target && cell.status === "done") done++;
      if (target && cell.status === "skipped-limit") skippedLimit++;
    }
  }
  return { done, skippedLimit, limited };
}
