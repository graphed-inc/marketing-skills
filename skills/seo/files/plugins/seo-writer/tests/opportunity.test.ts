import { expect, it } from "vitest";
import { readOpportunity } from "../app/utils/sw-opportunity.js";

it("reads a Search Console query with the numbers behind it", () => {
  expect(
    readOpportunity({
      project: "default",
      keyword: " coffee subscriptions ",
      position: "8.234567",
      impressions: "5592",
      clicks: "0",
    }),
  ).toEqual({
    projectId: "default",
    keyword: "coffee subscriptions",
    selection: { source: "manual", keywords: ["coffee subscriptions"] },
    evidence: ["Position 8.23", "5,592 impressions", "0 clicks"],
  });
});

it("keeps the saved source, so the queue reuses its metrics", () => {
  const base = { project: "default", keyword: "espresso beans" };
  expect(
    readOpportunity({ ...base, source: "list", list: "coffee" })?.selection,
  ).toEqual({ source: "list", listId: "coffee", keywords: ["espresso beans"] });
  expect(readOpportunity({ ...base, source: "shortlist" })?.selection).toEqual({
    source: "shortlist",
    keywords: ["espresso beans"],
  });
  expect(readOpportunity({ ...base, source: "list" })?.selection).toEqual({
    source: "manual",
    keywords: ["espresso beans"],
  });
});

it("ignores malformed links and evidence", () => {
  expect(readOpportunity({ project: "default" })).toBeUndefined();
  expect(readOpportunity({ keyword: "espresso beans" })).toBeUndefined();
  expect(
    readOpportunity({ project: "default", keyword: ["one", "two"] }),
  ).toBeUndefined();
  expect(
    readOpportunity({
      project: "default",
      keyword: "x".repeat(201),
    }),
  ).toBeUndefined();
  expect(
    readOpportunity({
      project: "default",
      keyword: "espresso beans",
      volume: "lots",
      kd: "",
      clicks: ["1", "2"],
    })?.evidence,
  ).toEqual([]);
});

it("keeps the report a keyword gap link came from", () => {
  expect(
    readOpportunity({
      project: "default",
      keyword: "decaf beans",
      source: "shortlist",
      run: "run-old",
    })?.selection,
  ).toEqual({
    source: "shortlist",
    runId: "run-old",
    keywords: ["decaf beans"],
  });
});

it("asks for the Search Console dates the numbers came from", () => {
  const link = {
    project: "default",
    keyword: "coffee subscriptions",
    position: "8.2",
    days: "28",
    through: "2026-12-10",
  };
  expect(readOpportunity(link)).toMatchObject({
    selection: {
      source: "manual",
      keywords: ["coffee subscriptions"],
      searchConsole: { days: 28, through: "2026-12-10" },
    },
    evidence: ["Position 8.2", "Search Console, Nov 13 – Dec 10, 2026"],
  });
  for (const broken of [{ days: "1" }, { through: "soon" }, { days: undefined }])
    expect(readOpportunity({ ...link, ...broken })).toMatchObject({
      selection: { source: "manual", keywords: ["coffee subscriptions"] },
      evidence: ["Position 8.2"],
    });
});
