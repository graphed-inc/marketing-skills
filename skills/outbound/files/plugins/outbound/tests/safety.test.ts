import type { AppTools } from "@graphed/cloud-sdk";
import { drizzle } from "drizzle-orm/pg-proxy";
import { describe, expect, it, vi } from "vitest";
import { buildPrompt, parseAgentDecision } from "../agent.js";
import { invokeDraftModel } from "../drafting.js";
import { BOUNCED, classifyInbound, sendGuard } from "../guards.js";
import {
  readCampaignStats,
  readLeadPage,
  readRecentMail,
} from "../instantly.js";
import { executeSend, type SendStore } from "../sending.js";
import { settings } from "../settings-shared.js";
import { storeLeads } from "../sync-storage.js";

const campaign = { id: "c1", name: "Studio", status: 1 };
const lead = { id: "l1", email: "lead@example.com", campaign: "c1", status: 1 };
const email = {
  id: "m1",
  campaign_id: "c1",
  thread_id: "t1",
  lead_id: "l1",
  lead: lead.email,
  from_address_email: lead.email,
  eaccount: "studio@example.com",
  subject: "Pricing",
  body: { text: "How much does it cost?" },
  timestamp_email: "2026-12-12T17:30:00Z",
  timestamp_created: "2026-12-12T17:30:00Z",
  ue_type: 2,
  is_auto_reply: 0,
};
const playbook =
  "Studio costs $40 per month. Answer only questions about that plan.";
const decision = {
  reasoning: "Asked about pricing",
  action: "reply",
  deal_status: "negotiating",
  reply_subject: "Pricing",
  reply_body: "Studio costs $40 per month.",
  escalation_reason: null,
  summary_for_owner: null,
};

const leadListPath = "/api/v2/leads/list";
type LeadListRequest = {
  campaign: string;
  limit: number;
  starting_after?: string;
};

function fixture(
  status = 1,
  reply = { status: 200, body: JSON.stringify({ id: "sent" }) },
  leadPage: (request: LeadListRequest) => {
    items: (typeof lead & { first_name?: string })[];
    next_starting_after?: string;
  } = () => ({ items: [{ ...lead, status }] }),
) {
  const calls: { path: string; method: string }[] = [];
  const leadListRequests: LeadListRequest[] = [];
  const fetch: AppTools["fetch"] = Object.assign(
    async (
      _service: string,
      path: string,
      options: { method?: "GET" | "POST"; body?: string } = {},
    ) => {
      calls.push({ path, method: options.method ?? "GET" });
      if (path === leadListPath && options.method === "POST") {
        const request: LeadListRequest = JSON.parse(options.body ?? "{}");
        leadListRequests.push(request);
        return { status: 200, body: JSON.stringify(leadPage(request)) };
      }
      if (options.method === "POST") return reply;
      const result = path.startsWith("/api/v2/campaigns?")
        ? { items: [campaign, { id: "c2" }, { id: "unmanaged" }] }
        : path === "/api/v2/campaigns/analytics"
          ? []
          : path.startsWith("/api/v2/emails?")
            ? { items: [email] }
            : path === "/api/v2/leads/l1"
              ? { ...lead, status }
              : { id: "sent" };
      return { status: 200, body: JSON.stringify(result) };
    },
    {
      public: async () => {
        throw new Error("Public fetch is unused");
      },
    },
  );
  let reserved = true;
  const results: string[] = [];
  const store: SendStore = {
    candidate: async () =>
      reserved
        ? {
            id: "d1",
            messageId: email.id,
            leadId: lead.id,
            leadEmail: lead.email,
            campaignId: campaign.id,
            mailbox: email.eaccount,
            recipient: lead.email,
            subject: email.subject,
            body: "Studio costs $40.",
            threadId: "t1",
            service: "instantly",
          }
        : null,
    finish: async (_attempt, outcome) => {
      reserved = false;
      results.push(outcome.reason ?? outcome.state);
    },
  };
  return { calls, fetch, store, results, leadListRequests };
}

async function readEverything(fetch: AppTools["fetch"]) {
  await readCampaignStats(fetch, "instantly");
  await readLeadPage(fetch, "instantly", campaign.id, null);
  return readRecentMail(fetch, "instantly", [campaign.id]);
}

describe("outbound delivery", () => {
  it.each(["draft", "off"] as const)(
    "scheduled processing in %s uses only Instantly read operations",
    async (mode) => {
      const { fetch, store, calls } = fixture();
      const { scheduleReply } = await import("../sending.js");
      await readEverything(fetch);
      await scheduleReply({
        mode,
        draftId: "d1",
        send: (id) => executeSend(store, fetch, id, "auto", 1),
      });
      expect(calls.filter(({ method }) => method !== "GET")).toEqual([
        { path: leadListPath, method: "POST" },
      ]);
    },
  );

  it("sync and model draft generation only use GET and POST to the Instantly lead list", async () => {
    const { fetch, calls } = fixture();
    const { messages } = await readEverything(fetch);
    let llmCalls = 0;
    const prompt = buildPrompt({
      playbook,
      thread: messages,
      model: "openai/gpt-4o-mini",
    });
    const reply = await invokeDraftModel(prompt, async () => {
      llmCalls++;
      return {
        text: "garbage",
        json: decision,
        model: "openai/gpt-4o-mini",
        run: "run",
        billedMicros: null,
      };
    });
    expect(llmCalls).toBe(1);
    expect(
      parseAgentDecision("json" in reply ? reply.json : undefined).action,
    ).toBe("reply");
    expect(calls.filter(({ method }) => method !== "GET")).toEqual([
      { path: leadListPath, method: "POST" },
    ]);
    expect(calls).not.toContainEqual({
      path: "/api/v2/emails/reply",
      method: "POST",
    });
  });

  it.each([null, "The lead agreed."])(
    "keeps required fields in a structured reply decision (owner summary: %s)",
    async (summary) => {
      const json = {
        ...decision,
        escalation_reason: summary === null ? null : "",
        summary_for_owner: summary,
      };
      const request = buildPrompt({ playbook, thread: [], model: "openai/gpt-4o-mini" });
      const reply = await invokeDraftModel(request, async () => ({
        text: "garbage",
        json,
        model: "openai/gpt-4o-mini",
        run: "run",
        billedMicros: null,
      }));
      expect(parseAgentDecision("json" in reply ? reply.json : undefined)).toEqual(json);
    },
  );

  it("a retried send step posts once and writes one audit result", async () => {
    const { fetch, store, calls, results } = fixture();
    await executeSend(store, fetch, "reply:m1", "human", 1);
    await executeSend(store, fetch, "reply:m1", "human", 2);
    await executeSend(store, fetch, "reply:m1", "human", 1);
    expect(calls.filter(({ method }) => method === "POST")).toEqual([
      { path: "/api/v2/emails/reply", method: "POST" },
    ]);
    expect(results).toEqual(["sent"]);
  });

  it("a retry cannot post again if delivery succeeded but the audit update failed", async () => {
    const { fetch, store, calls } = fixture();
    const failAudit: SendStore = {
      ...store,
      finish: async () => {
        throw new Error("Audit transaction lost");
      },
    };
    await expect(
      executeSend(failAudit, fetch, "reply:m1", "human", 1),
    ).rejects.toThrow("Audit transaction lost");
    await expect(
      executeSend(store, fetch, "reply:m1", "human", 2),
    ).resolves.toEqual({ state: "unverified" });
    expect(calls.filter(({ method }) => method === "POST")).toHaveLength(1);
  });

  it("records Instantly's ambiguous 400 as unverified and leaves the attempt spent", async () => {
    const { fetch, store, calls, results } = fixture(1, {
      status: 400,
      body: '{"send_outcome_unknown":true}',
    });
    await expect(
      executeSend(store, fetch, "reply:m1", "human", 1),
    ).resolves.toEqual({ state: "unverified" });
    await executeSend(store, fetch, "reply:m1", "human", 2);
    expect(calls.filter(({ method }) => method === "POST")).toHaveLength(1);
    expect(results).toEqual(["unverified"]);
  });

  it("a newly opted-out lead receives no email even in auto-send", async () => {
    const { fetch, store, calls, results } = fixture(-2);
    await executeSend(store, fetch, "reply:m1", "auto", 1);
    expect(calls.every(({ method }) => method === "GET")).toBe(true);
    expect(results).toEqual(["Lead opted out"]);
  });
});

describe("outbound lead sync", () => {
  it("follows three lead pages and upserts by Instantly lead ID", async () => {
    const { fetch, leadListRequests } = fixture(
      1,
      undefined,
      (request) => {
        switch (request.starting_after) {
          case undefined:
            return {
              items: [lead],
              next_starting_after: "long-cursor/page+2=",
            };
          case "long-cursor/page+2=":
            return {
              items: [{ ...lead, id: "l2", email: " SECOND@EXAMPLE.COM " }],
              next_starting_after: "page-3",
            };
          case "page-3":
            return { items: [{ ...lead, first_name: "Updated", status: -1 }] };
          default:
            throw new Error("Unexpected lead cursor");
        }
      },
    );
    const first = await readLeadPage(fetch, "instantly", "c1", null);
    const second = await readLeadPage(fetch, "instantly", "c1", first.next);
    const third = await readLeadPage(fetch, "instantly", "c1", second.next);
    expect(leadListRequests).toEqual([
      { campaign: "c1", limit: 100 },
      { campaign: "c1", limit: 100, starting_after: "long-cursor/page+2=" },
      { campaign: "c1", limit: 100, starting_after: "page-3" },
    ]);
    expect(third.next).toBeNull();

    const writes: unknown[][] = [];
    const db = drizzle(async (query, params) => {
      if (query.startsWith('insert into "outbound"."leads"')) {
        expect(query).toContain('on conflict ("id") do update');
        writes.push(params);
      }
      return { rows: [] };
    });
    for (const { leads } of [first, second, third]) await storeLeads(db, leads);
    expect(writes).toEqual(
      expect.arrayContaining([
        expect.arrayContaining(["l2", "second@example.com"]),
        expect.arrayContaining(["l1", "Updated", BOUNCED]),
      ]),
    );
  });
});

it.each([
  ["Please take me off your list.", "", false, "Lead opted out"],
  ["", "Undeliverable: studio quote", false, "Delivery bounced"],
  ["", "Thanks", true, "Automated reply"],
  ["I am out of the office through Friday.", "", false, "Automated reply"],
  ["What does it cost?", "", false, null],
])("classifies %s %s", (body, subject, autoReply, expected) => {
  expect(classifyInbound({ body, subject, autoReply, from: lead.email })).toBe(
    expected,
  );
});

it("applies caps, suppressions, stale replies, and confirmation at delivery", () => {
  const allowed = {
    origin: "human",
    mode: "draft",
    status: "approved",
    dailyCount: 0,
    dailyCap: 2,
    threadCount: 0,
    latest: true,
    suppressed: null,
    duplicate: false,
    ready: true,
  } as const;
  expect(sendGuard(allowed)).toBeNull();
  expect(sendGuard({ ...allowed, origin: "auto" })).toMatch(/Auto-send/);
  expect(sendGuard({ ...allowed, dailyCount: 2 })).toMatch(/Daily/);
  expect(sendGuard({ ...allowed, threadCount: 20 })).toMatch(/Thread/);
  expect(sendGuard({ ...allowed, latest: false })).toMatch(/newer/);
  expect(sendGuard({ ...allowed, duplicate: true })).toMatch(/already/);
  expect(sendGuard({ ...allowed, suppressed: "Lead opted out" })).toBe(
    "Lead opted out",
  );
});

it.each(["reply", "failed"])(
  "uses the final sample outcome to complete setup (%s)",
  async (action) => {
    const { default: saveSetup } = await import("../actions/save-setup.js");
    const attempt = "c57a8f36-5c3e-4ad9-a747-ac5d6e19316e";
    const config = settings.parse({ campaignIds: ["c1"] });
    const result = { text: "Sample result", action, draftId: null, attempt };
    const db = drizzle(async (query, params) => {
      if (query.includes('from "outbound"."setup"'))
        return {
          rows: [["workspace", "test", config, "2026-12-12T00:00:00Z"]],
        };
      if (
        query.includes('from "outbound"."tool_calls"') &&
        !params.includes("completed")
      )
        return {
          rows: [
            [
              "test:" + attempt,
              "run",
              "c1",
              "llm:sample",
              "failed",
              100,
              100,
              false,
              "first-tool-run",
              result,
              "2026-12-12T00:00:00Z",
            ],
          ],
        };
      return { rows: [] };
    });
    const outcome = saveSetup.handler(
      { step: "test", attempt },
      {
        db,
        settings: config,
        sql: async () => [],
        user: null,
        tools: {
          call: { start: vi.fn() },
          llm: { start: vi.fn(), estimate: vi.fn() },
          estimate: vi.fn(),
          catalog: vi.fn(),
          connections: vi.fn(),
          run: vi.fn(),
          fetch: Object.assign(vi.fn(), { public: vi.fn() }),
          warehouse: { query: vi.fn() },
        },
      },
    );
    if (action === "failed")
      await expect(outcome).rejects.toThrow("Complete the AI run");
    else await expect(outcome).resolves.toMatchObject({ step: "done" });
  },
);

it("retains the run ID when a bounded draft request rejects", async () => {
  const request = buildPrompt({
    playbook,
    thread: [],
    model: "openai/gpt-4o-mini",
  });
  const response = await invokeDraftModel(request, async (input) => {
    expect(input.maxTokens).toBeGreaterThan(0);
    expect(input.maxTokens).toBeLessThan(4096);
    throw Object.assign(new Error("Tool result is too large"), {
      run: "trn_fixture",
    });
  });
  expect(response).toMatchObject({ ok: false, run: "trn_fixture" });
});
