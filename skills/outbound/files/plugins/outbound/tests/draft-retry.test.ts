import { AsyncLocalStorage } from "node:async_hooks";
import type { WarehouseValue } from "@graphed/cloud-sdk";
import { drizzle } from "drizzle-orm/pg-proxy";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import type { InvokeLlm } from "../drafting.js";
import { draftCandidate } from "../draft-storage.js";
import { settings } from "../settings-shared.js";
import { draftOne } from "../workflows/draft.js";

const config = settings.parse({ sync: true });
const at = "2026-12-15T00:00:00Z";
const validReply = {
  action: "reply",
  reasoning: "They asked about the offer.",
  deal_status: "negotiating",
  reply_subject: "Hello",
  reply_body: "Here is how it works.",
  escalation_reason: null,
  summary_for_owner: null,
};

function fixture({
  guard = "Provider failed",
  sent = false,
  failed = true,
  fresh = false,
} = {}) {
  const archive: WarehouseValue[][] = [];
  const reservations: WarehouseValue[][] = [];
  let call: WarehouseValue[] = [
    "reply:m",
    "first",
    "c",
    "llm:reply",
    failed ? "failed" : "completed",
    100,
    100,
    false,
    "trn_first",
    failed ? null : { action: "escalate" },
    at,
  ];
  let draft: WarehouseValue[] = [
    "m",
    "m",
    "c",
    "t",
    1,
    "",
    "",
    "blocked",
    guard,
    null,
    null,
    100,
    false,
    at,
    at,
  ];
  if (fresh) {
    call = [];
    draft = [];
  }
  const db = drizzle(async (statement, raw) => {
    const params = z.array(z.json()).parse(raw);
    if (statement.startsWith('update "outbound"."tool_calls" set "id"')) {
      archive.push([params[1] ?? null, call[6] ?? null]);
      call = [];
    }
    if (statement.startsWith('insert into "outbound"."tool_calls"')) {
      reservations.push(params);
      call = [...params.slice(0, 6), null, true, null, null, at];
    }
    if (statement.startsWith('insert into "outbound"."drafts"')) {
      if (!draft.length || statement.includes("do update"))
        draft = [...params.slice(0, 13), at, at];
    }
    if (statement.startsWith('update "outbound"."tool_calls" set "status"')) {
      call[4] = params.at(-3) ?? null;
      call[6] = typeof params[1] === "number" ? params[1] : (call[6] ?? null);
    }
    if (statement.startsWith('update "outbound"."drafts" set "guard"'))
      draft[8] = params[0] ?? null;
    if (!statement.startsWith("select")) return { rows: [] };
    if (statement.includes('from "outbound"."setup"'))
      return { rows: [["workspace", "done", config, at]] };
    if (statement.includes('from "outbound"."campaigns"'))
      return { rows: [["c", "Campaign", 1, {}, "draft", true, 10, at]] };
    if (statement.includes('from "outbound"."playbooks"'))
      return {
        rows: [["c", 1, "Reply only using the facts in this playbook.", at]],
      };
    if (
      statement.startsWith('select "id"') &&
      statement.includes('from "outbound"."messages"')
    )
      return {
        rows: [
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
        ],
      };
    if (
      statement.startsWith('select "id"') &&
      statement.includes('from "outbound"."drafts"') &&
      params.includes("m")
    )
      return { rows: draft.length ? [draft] : [] };
    if (statement.includes('from "outbound"."tool_calls"')) {
      if (statement.includes("sum(")) return { rows: [[100]] };
      if (params[0] === call[0])
        return {
          rows: [
            statement.startsWith('select "id"') ? call : [call[4], call[9]],
          ],
        };
    }
    if (statement.includes('from "outbound"."sends"') && sent)
      return { rows: [["send:m"]] };
    return { rows: [] };
  });
  const llm = vi.fn<InvokeLlm>(async () => ({
    text: "",
    json: validReply,
    model: "openai/gpt-4o-mini",
    run: "trn_retry",
    billedMicros: 120,
  }));
  const context = { db, settings: config, tools: { llm }, sql: async () => [] };
  async function run(scheduled: boolean, runId: string) {
    const storage = Reflect.get(
      globalThis,
      Symbol.for("WORKFLOW_STEP_CONTEXT_STORAGE"),
    );
    if (!(storage instanceof AsyncLocalStorage))
      throw new Error("Missing step context");
    const key = Symbol.for("graphed.workflow.context");
    const original = Reflect.get(globalThis, key);
    try {
      Reflect.set(
        globalThis,
        key,
        (callback: (value: typeof context) => Promise<object>) =>
          callback(context),
      );
      return await storage.run(
        { workflowMetadata: { workflowRunId: runId } },
        () => draftOne({ threadId: "t", scheduled }),
      );
    } finally {
      Reflect.set(globalThis, key, original);
    }
  }
  return { archive, reservations, db, llm, run, getDraft: () => draft };
}

it("retries a saved generation failure only on request and keeps the prior charge", async () => {
  const test = fixture();
  expect(await test.run(true, "scheduled")).toMatchObject({
    action: "skipped",
  });
  expect(test.llm).not.toHaveBeenCalled();
  expect(await test.run(false, "manual")).toMatchObject({
    action: "reply",
    draftId: "m",
  });
  expect(test.archive).toEqual([["reply:m:ended:first", 100]]);
  expect(test.reservations).toEqual([
    expect.arrayContaining(["reply:m", "manual", "reserved"]),
  ]);
  expect(test.llm.mock.calls[0]?.[0].idempotencyKey).not.toBe("reply:m");
  expect(test.getDraft()).toEqual(
    expect.arrayContaining(["drafted", validReply.reply_body]),
  );
});

it.each([
  { guard: "Escalated: Needs approval", failed: false },
  { guard: "Ignored: No reply needed", failed: false },
  { guard: "Lead opted out", failed: false },
  { sent: true },
])(
  "leaves a blocked draft closed when it cannot be retried (%j)",
  async (options) => {
    const test = fixture(options);
    expect(await draftCandidate(test.db, "t", true)).toBeNull();
    expect(await test.run(false, "manual")).toMatchObject({
      action: "skipped",
    });
    expect(test.llm).not.toHaveBeenCalled();
  },
);

it.each(["provider error", "missing JSON"])(
  "shows a generation error and retries after %s",
  async (failure) => {
    const test = fixture({ fresh: true });
    if (failure === "provider error")
      test.llm.mockRejectedValueOnce(new Error("Provider unavailable"));
    else
      test.llm.mockResolvedValueOnce({
        text: "not JSON",
        model: "openai/gpt-4o-mini",
        run: "trn_first",
        billedMicros: 100,
      });
    expect(await test.run(false, "first")).toMatchObject({ action: "failed" });
    expect(test.getDraft()).toEqual(
      expect.arrayContaining([
        "blocked",
        expect.stringContaining("Draft generation failed"),
      ]),
    );
    expect(await test.run(true, "scheduled")).toMatchObject({
      action: "skipped",
    });
    expect(await test.run(false, "manual")).toMatchObject({ action: "reply" });
    expect(test.llm).toHaveBeenCalledTimes(2);
  },
);
