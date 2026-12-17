import type { AppTools } from "@graphed/cloud-sdk";
import { drizzle } from "drizzle-orm/pg-proxy";
import { afterEach, beforeEach, expect, it } from "vitest";
import { settings } from "../settings-shared.js";
import { scheduledWorkflow } from "../workflows/scheduled.js";
import { syncWorkflow } from "../workflows/sync.js";

type Step = { requests: string[]; writes: string[] };
type Call = {
  path: string;
  campaign?: string;
  cursor?: string;
};

const contextKey = Symbol.for("graphed.workflow.context");
const original = Reflect.get(globalThis, contextKey);
const lead = (id: string, campaign = "c1", status = 1) => ({
  id,
  campaign,
  email: `${id}@example.com`,
  status,
});
const mail = (id: string, leadId: string) => ({
  id,
  campaign_id: "c1",
  thread_id: `t-${id}`,
  lead_id: leadId,
  lead: `${leadId}@example.com`,
  from_address_email: `${leadId}@example.com`,
  eaccount: "studio@example.com",
  subject: "Pricing",
  body: { text: "How much does it cost?" },
  timestamp_created: "2026-12-12T17:30:00Z",
  ue_type: 2,
});

let config = settings.parse({});
let steps: Step[] = [];
/** What each committed step left in the database. */
let saved: Step[] = [];
let onCall: (call: Call) => void = () => {};
let pages = 1;
let inbox = [mail("m1", "l1")];

function json(value: object) {
  return { status: 200, body: JSON.stringify(value) };
}

function stepContext(step: Step) {
  const db = drizzle(async (query, params) => {
    if (query.includes('from "outbound"."setup"'))
      return {
        rows: [["workspace", "done", config, "2026-12-12T00:00:00Z"]],
      };
    const table = /^insert into "outbound"\."(\w+)"/.exec(query)?.[1];
    if (table) step.writes.push(`${table}:${params[0]}`);
    return { rows: [] };
  });
  const fetch: AppTools["fetch"] = Object.assign(
    async (
      _service: string,
      path: string,
      options: { method?: "GET" | "POST"; body?: string } = {},
    ) => {
      const body: { campaign?: string; starting_after?: string } = JSON.parse(
        options.body ?? "{}",
      );
      const call = {
        path,
        campaign: body.campaign,
        cursor: body.starting_after,
      };
      step.requests.push(
        [path.split("?")[0], body.campaign, body.starting_after]
          .filter(Boolean)
          .join(" "),
      );
      onCall(call);
      if (path === "/api/v2/leads/list") {
        const page = Number(body.starting_after ?? 1);
        return json({
          items: [lead(`${body.campaign}-${page}`, body.campaign)],
          next_starting_after: page < pages ? String(page + 1) : null,
        });
      }
      if (path.startsWith("/api/v2/campaigns?"))
        return json({ items: [{ id: "c1" }, { id: "c2" }] });
      if (path === "/api/v2/campaigns/analytics") return json([]);
      if (path.startsWith("/api/v2/emails?")) return json({ items: inbox });
      return json(lead(path.replace("/api/v2/leads/", "")));
    },
    {
      public: async () => {
        throw new Error("Public fetch is unused");
      },
    },
  );
  return { db, settings: config, tools: { fetch } };
}

beforeEach(() => {
  config = settings.parse({ campaignIds: ["c1", "c2"], sync: true });
  steps = [];
  saved = [];
  onCall = () => {};
  pages = 1;
  inbox = [mail("m1", "l1")];
  Reflect.set(
    globalThis,
    contextKey,
    async <T>(
      callback: (value: ReturnType<typeof stepContext>) => Promise<T>,
    ) => {
      const step = { requests: [], writes: [] };
      steps.push(step);
      const result = await callback(stepContext(step));
      saved.push(step);
      return result;
    },
  );
});
afterEach(() => {
  Reflect.set(globalThis, contextKey, original);
});

const leadPages = () =>
  steps.flatMap(({ requests }) =>
    requests.filter((request) => request.startsWith("/api/v2/leads/list")),
  );

it("reads and saves one lead page per step, up to ten pages a campaign", async () => {
  pages = 12;
  await expect(syncWorkflow()).resolves.toEqual({
    synced: 2,
    messages: 1,
    truncated: true,
    enabled: true,
  });
  expect(leadPages()).toHaveLength(20);
  for (const { requests, writes } of steps) {
    const lists = requests.filter((path) => path.includes("/leads/list"));
    expect(lists.length).toBeLessThanOrEqual(1);
    if (lists.length) {
      expect(requests).toHaveLength(1);
      expect(writes).toHaveLength(1);
    }
  }
});

it("keeps the pages already saved when a later page fails", async () => {
  pages = 3;
  onCall = ({ cursor }) => {
    if (cursor === "3") throw new Error("Instantly timed out");
  };
  await expect(syncWorkflow()).rejects.toThrow("Instantly timed out");
  expect(saved.flatMap(({ writes }) => writes)).toEqual([
    "campaigns:c1",
    "campaigns:c2",
    "leads:c1-1",
    "leads:c1-2",
  ]);
});

it("saves a message only with the current status of its lead", async () => {
  inbox = Array.from({ length: 25 }, (_, index) =>
    mail(`m${index}`, `l${index}`),
  );
  await syncWorkflow();
  const last = saved.at(-1);
  expect(last?.requests).toHaveLength(26);
  expect(last?.writes).toEqual([
    ...inbox.map(({ lead_id }) => `leads:${lead_id}`),
    ...inbox.map(({ id }) => `messages:${id}`),
  ]);
  expect(saved.slice(0, -1).flatMap(({ writes }) => writes)).not.toContainEqual(
    expect.stringMatching(/^messages:/),
  );
});

it.each([
  ["the connection changes", { externalService: "other" }, syncWorkflow],
  ["scheduled sync is turned off", { sync: false }, scheduledWorkflow],
])("stops saving when %s during a sync", async (_name, change, workflow) => {
  pages = 3;
  onCall = ({ cursor }) => {
    if (cursor === "2") config = { ...config, ...change };
  };
  await expect(workflow()).resolves.toMatchObject({ enabled: false });
  expect(saved.flatMap(({ writes }) => writes)).toEqual([
    "campaigns:c1",
    "campaigns:c2",
    "leads:c1-1",
  ]);
  expect(leadPages()).toEqual([
    "/api/v2/leads/list c1",
    "/api/v2/leads/list c1 2",
  ]);
});
