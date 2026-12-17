import { expectStructuralSchema } from "./structural-schema.js";
import { AsyncLocalStorage } from "node:async_hooks";
import type { LlmRequest, WarehouseValue } from "@graphed/cloud-sdk";
import { drizzle } from "drizzle-orm/pg-proxy";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { estimateRequestMicros } from "../ai-cost.js";
import { settings } from "../settings-shared.js";
import { draftOne } from "../workflows/draft.js";

it.each([
  { kind: "sample" as const, oversized: true },
  { kind: "sample" as const, oversized: false },
  { kind: "sample" as const, oversized: false, missingJson: true },
  { kind: "starter" as const, oversized: false },
])(
  "settles a $kind model call (oversized: $oversized, missing JSON: $missingJson)",
  async ({ kind, oversized, missingJson }) => {
    const writes: { statement: string; params: WarehouseValue[] }[] = [];
    const config = settings.parse({});
    const db = drizzle(async (statement, params) => {
      if (statement.includes('from "outbound"."setup"'))
        return { rows: [["workspace", "done", config, null]] };
      if (statement.startsWith("insert") || statement.startsWith("update"))
        writes.push({ statement, params: z.array(z.json()).parse(params) });
      return { rows: [] };
    });
    const storage = Reflect.get(
      globalThis,
      Symbol.for("WORKFLOW_STEP_CONTEXT_STORAGE"),
    );
    if (!(storage instanceof AsyncLocalStorage))
      throw new Error("Missing step context");
    const contextKey = Symbol.for("graphed.workflow.context");
    const beforeContext = Reflect.get(globalThis, contextKey);
    let estimate = 0;
    const starter = "# Sample playbook\n\nOnly use the details included above.";
    const llm = vi.fn(async (request: LlmRequest) => {
      estimate = estimateRequestMicros(request);
      expect(request.maxTokens).toBe(600);
      expect(writes[0]?.params).toEqual(
        expect.arrayContaining(["reserved", estimate]),
      );
      if (oversized)
        throw {
          name: "ToolResultTooLargeError",
          run: "trn_sample",
          billedMicros: 120_000,
        };
      if (kind === "starter") {
        expect(request.schema).toBeUndefined();
        return {
          text: starter,
          model: "openai/gpt-4o-mini",
          run: "trn_sample",
          billedMicros: 120_000,
        };
      }
      expectStructuralSchema(request.schema);
      const decision = {
        action: "reply",
        reasoning: "They asked a question.",
        deal_status: "negotiating",
        reply_subject: "Sample email",
        reply_body: "Here is how it works.",
        escalation_reason: null,
        summary_for_owner: null,
      };
      return {
        text: missingJson ? JSON.stringify(decision) : "garbage",
        ...(missingJson ? {} : { json: decision }),
        model: "openai/gpt-4o-mini",
        run: "trn_sample",
        billedMicros: 120_000,
      };
    });
    const context = { db, settings: config, tools: { llm } };
    try {
      Reflect.set(
        globalThis,
        contextKey,
        (callback: (value: typeof context) => Promise<object>) =>
          callback(context),
      );
      const input =
        kind === "starter"
          ? { kind, copy: "This is the campaign copy." }
          : {
              kind,
              markdown:
                "# Product\n\nReply only using the facts in this playbook.",
              sample: "How does the service work?",
            };
      const result = await storage.run(
        { workflowMetadata: { workflowRunId: "workflow" } },
        () => draftOne({ ...input, confirmed: true, attempt: "attempt" }),
      );
      expect(llm).toHaveBeenCalledTimes(1);
      const failed = oversized || missingJson;
      expect(result.action).toBe(failed ? "failed" : kind === "starter" ? "starter" : "reply");
      expect(result.text).toContain(
        oversized
          ? "trn_sample, billed 12 credits"
          : missingJson
            ? "This Graphed platform does not support reply schemas yet, so outbound reply drafting cannot run. Ask for the platform update, then retry."
            : kind === "starter"
              ? starter
              : "Here is how it works.",
      );
      expect(estimate).toBeGreaterThan(0);
      expect(writes[1]?.params).toEqual(
        expect.arrayContaining([
          120_000,
          false,
          "trn_sample",
          failed ? "failed" : "completed",
        ]),
      );
      if (failed) expect(writes[1]?.statement).not.toContain('"result"');
    } finally {
      Reflect.set(globalThis, contextKey, beforeContext);
    }
  },
);
