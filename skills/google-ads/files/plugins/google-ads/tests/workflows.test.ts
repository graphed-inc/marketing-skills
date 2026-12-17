import { expect, it } from "vitest";
import { drizzle } from "drizzle-orm/pg-proxy";
import type { QueryTools } from "@graphed/cloud-sdk";
import applyApproved from "../actions/apply-approved.js";
import { unavailableWriter } from "../ads-writer.js";
import { applyBatch, type ApplyOutcome } from "../apply.js";
import type { AdsMutate, AdsWriter } from "../ads-writer.js";
import type { Proposal } from "../domain-shared.js";
import { collectReview } from "../review.js";
import { platformExplanation, settings } from "../settings-shared.js";

const config = settings.parse({
  customerId: "10",
  warehouseSchema: "google_ads_fixture",
  campaigns: { testing: "1", winners: "2", brand: "3" },
});
const proposal: Proposal = {
  id: "proposal",
  status: "approved",
  guard: null,
  kind: "negative",
  reason: "Off intent",
  evidence: {},
  change: {
    kind: "negative",
    campaign: "Testing",
    campaignId: "1",
    term: "free template",
    matchType: "EXACT",
  },
};
function fakeTools() {
  const calls: string[] = [];
  const fetch: QueryTools["fetch"] = Object.assign(
    async (service: string, path: string) => {
      calls.push(service + path);
      return { status: 500, body: "" };
    },
    {
      public: async (url: string) => {
        calls.push(url);
        throw new Error("Unexpected public fetch");
      },
    },
  );
  const unexpected = () => {
    throw new Error("Unexpected query tool");
  };
  const tools: QueryTools = {
    fetch,
    estimate: unexpected,
    catalog: unexpected,
    llm: { estimate: unexpected },
    connections: unexpected,
    warehouse: {
      query: async ({ sql }) => {
        const day = new Date().toISOString().slice(0, 10);
        const tables = [
          "campaign_stats",
          "campaign_history",
          "ad_group_history",
          "ad_group_criterion_history",
          "search_term_keyword_stats",
        ];
        if (sql.includes("information_schema"))
          return {
            columns: [],
            rows: tables.map((table_name) => ({
              table_schema: config.warehouseSchema,
              table_name,
              column_name: "id",
            })),
          };
        if (sql.includes("max_d"))
          return { columns: [], rows: [{ max_d: day }] };
        if (sql.includes("search_term_keyword_stats"))
          return {
            columns: [],
            rows: [
              {
                term: "free template",
                campaign_id: "1",
                spend: 70,
                conversions: 0,
              },
            ],
          };
        return { columns: [], rows: [] };
      },
    },
  };
  return { calls, tools };
}
it("review and apply call neither tools.fetch nor tools.fetch.public with either writes setting", async () => {
  const { tools, calls } = fakeTools();
  for (const enabled of [false, true]) {
    const configForRun = { ...config, writes: { enabled } };
    const review = await collectReview(configForRun, tools);
    expect(review.terms.map(({ term }) => term)).toEqual(["free template"]);
    await applyBatch(
      configForRun,
      [proposal],
      { lagHours: 1, negatives: 0, budgets: 0 },
      unavailableWriter,
      async () => {},
    );
  }
  expect(calls).toEqual([]);
});

it("apply-approved always refuses with the platform explanation", async () => {
  const { tools, calls } = fakeTools();
  const forbidden = () => {
    throw new Error("Unexpected tool or SQL call");
  };
  await expect(
    applyApproved.handler(
      {},
      {
        db: drizzle(forbidden),
        sql: forbidden,
        user: null,
        tools: {
          ...tools,
          call: { start: forbidden },
          llm: { ...tools.llm, start: forbidden },
          run: forbidden,
        },
      },
    ),
  ).rejects.toThrow(platformExplanation);
  expect(calls).toEqual([]);
});

it("rechecks Brand and the daily cap before writing and records each attempted mutate", async () => {
  const requests: AdsMutate[] = [];
  const rows: ApplyOutcome[] = [];
  const writer: AdsWriter = {
    async apply(request) {
      requests.push(request);
      return requests.length === 1
        ? { ok: true, resourceNames: ["criterion"] }
        : { ok: false, reason: "provider" };
    },
  };
  await applyBatch(
    {
      ...config,
      writes: { enabled: true },
      caps: { ...config.caps, negatives: 2 },
    },
    [
      {
        ...proposal,
        id: "brand",
        change: { ...proposal.change, campaignId: "3" },
      },
      proposal,
      {
        ...proposal,
        id: "failed",
        change: {
          kind: "negative",
          campaign: "Testing",
          campaignId: "1",
          term: "free download",
          matchType: "EXACT",
        },
      },
      {
        ...proposal,
        id: "capped",
        change: {
          kind: "negative",
          campaign: "Testing",
          campaignId: "1",
          term: "free demo",
          matchType: "EXACT",
        },
      },
    ],
    { lagHours: 1, negatives: 0, budgets: 0 },
    writer,
    async (outcome) => {
      rows.push(outcome);
    },
  );
  expect(requests).toHaveLength(2);
  expect(rows.map(({ status, guard }) => [status, guard])).toEqual([
    ["blocked-by-guard", "brand_protection"],
    ["applied", null],
    ["failed", null],
    ["blocked-by-guard", "negative_cap"],
  ]);
  expect(
    rows.flatMap(({ mutation }) => (mutation ? [mutation.response] : [])),
  ).toEqual([
    { ok: true, resourceNames: ["criterion"] },
    { ok: false, reason: "provider" },
  ]);
});
