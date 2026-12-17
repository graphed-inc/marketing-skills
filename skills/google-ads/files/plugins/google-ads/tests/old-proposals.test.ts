import { drizzle } from "drizzle-orm/pg-proxy";
import { expect, it } from "vitest";
import type { Change, Evidence, Proposal } from "../domain-shared.js";
import { decide } from "../decisions.js";
import { settings } from "../settings-shared.js";
import { storeDrafts } from "../storage.js";
import { approvedCsv } from "../ui-shared.js";

const testing = { campaign: "Testing", campaignId: "1" };
const negative: Change = {
  ...testing,
  kind: "negative",
  term: "free templates",
  matchType: "EXACT",
};
const promote: Change = {
  kind: "promote",
  campaign: "Winners",
  campaignId: "2",
  term: "analytics software",
  matchType: "EXACT",
  adGroup: "EXACT | analytics software",
  testingCampaign: "Testing",
};
const seed: Change = {
  ...testing,
  kind: "seed",
  term: "marketing dashboards",
  matchType: "PHRASE",
  adGroup: "Discovery",
  adGroupId: "21",
};
const budget: Change = {
  ...testing,
  kind: "budget",
  budgetId: "91",
  nextDaily: 45,
  counter: {
    campaign: "Winners",
    campaignId: "2",
    budgetId: "92",
    nextDaily: 155,
  },
};
const adGroupOnly: Evidence = { spend: 90, conversions: 0 };
const wholeCampaign: Evidence = { ...adGroupOnly, scope: "campaign" };

function proposal(
  change: Change,
  evidence: Evidence,
  status: Proposal["status"],
): Proposal {
  return {
    id: "p1",
    kind: change.kind,
    change,
    evidence,
    status,
    guard: null,
    reason: "",
  };
}

const config = settings.parse({});

/** Holds the proposals table in memory and answers the queries these functions make. */
async function database(
  change: Change,
  evidence: Evidence,
  status: Proposal["status"],
) {
  type Cell = string | null;
  const rows: Record<string, Cell>[] = [];
  const queries: string[] = [];
  const proxy = drizzle(async (query, params) => {
    queries.push(query);
    const row = rows.find(({ id }) => params.includes(id));
    if (query.startsWith("insert")) {
      const [, names = "", values = ""] =
        /\(([^)]*)\) values \(([^)]*)\)/.exec(query) ?? [];
      const cells = values.split(", ");
      const added = Object.fromEntries(
        names.split(", ").map((name, index): [string, Cell] => {
          const slot = /^\$(\d+)$/.exec(cells[index] ?? "")?.[1];
          return [name.slice(1, -1), slot ? String(params[+slot - 1]) : null];
        }),
      );
      rows.push(added);
      return { rows: [[added.id]] };
    }
    if (query.startsWith("update") && row) {
      const anyOf = query.includes('"status" in');
      if (anyOf && !params.slice(1).includes(row.status)) return { rows: [] };
      row.status = String(params[0]);
      return { rows: [[row.id, row.status]] };
    }
    if (query.includes('select "fingerprint"'))
      return {
        rows: rows
          .filter((entry) => params.includes(entry.status))
          .map(({ fingerprint }) => [fingerprint]),
      };
    if (query.includes('."proposals"') && row)
      return { rows: [[row.status, row.change, row.evidence]] };
    return { rows: [] };
  });
  const db = Object.assign(proxy, {
    transaction: <T>(run: (tx: typeof proxy) => Promise<T>) => run(proxy),
  });
  const draft = { kind: change.kind, change, evidence, reason: "" };
  const propose = (attempt: string, next = draft) =>
    storeDrafts(db, config, attempt, [next]);
  await propose("first");
  const [saved] = rows;
  if (!saved?.id) throw new Error("The proposal was not stored");
  saved.status = status;
  const { id } = saved;
  return {
    queries,
    propose: (attempt: string, figures: Evidence) =>
      propose(attempt, { ...draft, evidence: figures }),
    status: () => saved.status,
    decide: (decision: "approved" | "rejected") =>
      decide(id, decision, { db, settings: config }).then(
        (result) => result.status,
        (error: Error) => error.message,
      ),
  };
}

it.each([
  ["negative", negative],
  ["promote", promote],
])(
  "leaves an approved %s measured in one ad group out of the CSV",
  (_kind, change) => {
    const csv = approvedCsv([
      proposal(change, adGroupOnly, "approved"),
      proposal(budget, adGroupOnly, "approved"),
    ]);
    expect(csv).not.toContain("term" in change ? change.term : "");
    expect(csv).toContain("Testing,,,,Set budget,45");
  },
);

it.each([
  ["negative", negative],
  ["promote", promote],
])(
  "refuses to approve a %s measured in one ad group",
  async (_kind, change) => {
    for (const status of ["proposed", "approved"] as const) {
      const store = await database(change, adGroupOnly, status);
      await expect(store.decide("approved")).resolves.toBe(
        "Measured in one ad group only. Reject it and run a new review for campaign-wide figures.",
      );
      expect(store.status()).toBe(status);
    }
  },
);

it.each([
  ["negative", negative],
  ["promote", promote],
])(
  "clears an approved %s measured in one ad group, so its term can be proposed again",
  async (_kind, change) => {
    const store = await database(change, adGroupOnly, "approved");
    await expect(store.propose("blocked", wholeCampaign)).resolves.toBe(0);
    await expect(store.decide("rejected")).resolves.toBe("rejected");
    expect(store.status()).toBe("rejected");
    await expect(store.propose("second", wholeCampaign)).resolves.toBe(1);
  },
);

it("reads the proposal under a lock before deciding", async () => {
  const store = await database(negative, adGroupOnly, "approved");
  await store.decide("rejected");
  expect(store.queries).toContainEqual(expect.stringMatching(/for update$/));
});

it.each([
  ["campaign-wide negative", negative, wholeCampaign],
  ["keyword picked in setup", seed, { note: "Operator-selected keyword" }],
  ["budget move", budget, adGroupOnly],
])("still keeps an approved %s approved", async (_name, change, evidence) => {
  const store = await database(change, evidence, "approved");
  await expect(store.decide("rejected")).resolves.toBe(
    "This proposal is no longer awaiting a decision.",
  );
  await expect(store.decide("approved")).resolves.toBe("approved");
  expect(store.status()).toBe("approved");
});

it.each([
  ["campaign-wide negative", negative, wholeCampaign],
  ["campaign-wide promotion", promote, wholeCampaign],
  ["keyword picked in setup", seed, { note: "Operator-selected keyword" }],
  ["budget move", budget, adGroupOnly],
])("still approves and exports a %s", async (_name, change, evidence) => {
  const store = await database(change, evidence, "proposed");
  await expect(store.decide("approved")).resolves.toBe("approved");
  const csv = approvedCsv([proposal(change, evidence, "approved")]);
  expect(csv).toContain("term" in change ? change.term : "Set budget");
});
