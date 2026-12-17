import { expectStructuralSchema } from "./structural-schema.js";
import type { AppSql, SqlParam, SqlRow, TextLlm } from "@graphed/cloud-sdk";
import { expect, it, vi } from "vitest";
import {
  draftBusiness,
  canOpenSeoWorkspace,
  setupDraftRequest,
  firstResearchInput,
  firstResearchEstimate,
  firstResearchScope,
  keywordGapEstimate,
  setupDraftEstimate,
  researchRunInput,
  setupUpdate,
} from "../setup.js";
import { settings } from "../inputs.js";
import { readSetup, saveSetup } from "../setup-storage.js";
import { formatCreditEstimate } from "../ai-cost.js";

it("skips first research and opens the workspace without a paid run", async () => {
  const values = {
    domain: "example.com",
    location: 2840,
    language: "en",
    about: "We sell roasted coffee beans.",
    competitors: "rival.com",
    gscSite: "sc-domain:example.com",
    ga4Property: "",
    brandTerms: "example",
    warning: "",
  };
  let saved = {
    state: JSON.stringify({ step: "sources", values }),
    revision: 5,
  };
  let writes = 0;
  const sql: AppSql = async <Row extends SqlRow>(
    strings: TemplateStringsArray,
    ...params: SqlParam[]
  ) => {
    const statement = strings.join("?");
    let rows: SqlRow[];
    if (statement.includes("SELECT state::text")) {
      rows = [saved];
    } else if (statement.includes("INSERT INTO setup")) {
      const [revision, state] = params;
      if (typeof revision !== "number" || typeof state !== "string")
        throw new Error("Invalid setup write");
      saved = { revision, state };
      writes++;
      rows = [saved];
    } else {
      throw new Error(`Unexpected SQL: ${statement}`);
    }
    return rows as Row[];
  };
  const config = settings.parse({ domain: values.domain });
  const skip = setupUpdate.parse({
    step: null,
    revision: 5,
    values: { ...values, gscSite: "" },
  });
  await expect(saveSetup(sql, config, skip)).rejects.toThrow(
    "Complete the current setup step first",
  );
  saved.state = JSON.stringify({
    step: "research",
    values,
    pending: "paid-attempt",
  });
  await expect(saveSetup(sql, config, skip)).rejects.toThrow(
    "Complete the current setup step first",
  );
  saved.state = JSON.stringify({ step: "research", values });
  expect(canOpenSeoWorkspace(await readSetup(sql, config))).toBe(false);
  await expect(saveSetup(sql, config, skip)).resolves.toMatchObject({
    step: null,
    revision: 6,
  });
  const reloaded = await readSetup(sql, config);
  expect(canOpenSeoWorkspace(reloaded)).toBe(true);
  expect(reloaded.values.gscSite).toBe(values.gscSite);
  expect(writes).toBe(1);
});

it("drafts a plain description and drops generic sites and duplicates in code", async () => {
  const llm = vi.fn<TextLlm>().mockResolvedValue({
    model: "fixture",
    text: "fixture text",
    json: {
      about: "North Star sells roasted coffee beans. It serves home brewers.",
      competitors: [
        "reddit.com",
        "en.wikipedia.org",
        "youtube.com",
        "nytimes.com",
        "example.com",
        "https://www.rival.com/",
        "rival.com",
        "coffee.com",
      ],
      brandTerms: ["North Star"],
    },
  });
  expect(
    await draftBusiness(
      "example.com",
      async () => "Our roasted coffee beans",
      llm,
    ),
  ).toEqual({
    about: "North Star sells roasted coffee beans. It serves home brewers.",
    competitors: ["rival.com", "coffee.com"],
    brandTerms: ["North Star"],
    warning: expect.stringContaining("Dropped 6 setup items"),
  });
  expect(llm.mock.calls[0]?.[0].messages.at(-1)?.content).toContain(
    "Our roasted coffee beans",
  );
});

it("reports a text-only setup reply without attempting repair", async () => {
  const llm = vi.fn<TextLlm>().mockResolvedValue({
    text: JSON.stringify({
      about: "North Star sells roasted coffee beans.",
      competitors: ["rival.com"],
      brandTerms: ["North Star"],
    }),
    model: "fixture",
  });
  const result = await draftBusiness(
    "example.com",
    async () => "Coffee beans",
    llm,
  );
  expect(llm).toHaveBeenCalledTimes(1);
  expect(result).toMatchObject({
    about: "",
    warning:
      "This Graphed platform does not support reply schemas yet, so SEO setup drafting cannot run. Ask for the platform update, then retry.",
  });
});

it("lets the user continue manually after invalid model JSON", async () => {
  const llm = vi
    .fn<TextLlm>()
    .mockRejectedValue(
      new Error("The platform rejected the structured output"),
    );
  expect(
    await draftBusiness(
      "example.com",
      async () => "Our roasted coffee beans",
      llm,
    ),
  ).toMatchObject({
    about: "",
    competitors: [],
    warning: expect.stringContaining("manually"),
  });
});

it("rejects attempts to start first research without an explicit yes", () => {
  const paid = vi.fn();
  for (const input of [{}, { confirmed: false }, { confirmed: "yes" }]) {
    const parsed = firstResearchInput.safeParse({ attempt: "a", ...input });
    if (parsed.success) paid();
    expect(parsed.success).toBe(false);
  }
  expect(paid).not.toHaveBeenCalled();
  expect(
    firstResearchInput.safeParse({ confirmed: true, attempt: "a" }).success,
  ).toBe(true);
  expect(
    researchRunInput.safeParse({ confirmed: false, projectId: "default" })
      .success,
  ).toBe(false);
  expect(
    researchRunInput.safeParse({ confirmed: true, projectId: "default" })
      .success,
  ).toBe(true);
});

it("estimates setup AI and the tool-only first research with keyword gaps", () => {
  expect(setupDraftEstimate).toEqual({
    credits: 0.3192,
    toolCredits: 0,
    aiCredits: 0.3192,
    maxCredits: 0.4485,
    llmCalls: 1,
    aiEstimated: true,
  });
  const researchQuote = firstResearchEstimate([
    "first.test",
    "second.test",
    "third.test",
    "fourth.test",
  ]);
  expect(researchQuote).toEqual({
    credits: 41.4828,
    toolCredits: 41.4828,
    aiCredits: 0,
    maxCredits: 113.7948,
    llmCalls: 0,
    aiEstimated: true,
    competitorSizeUncertain: true,
  });
  expect(formatCreditEstimate(researchQuote)).toBe(
    "41.48 – 113.79 credits (competitor size unknown)",
  );
});

it("estimates the keyword gap from ranked keyword pages and optional SERP checks", () => {
  expect(keywordGapEstimate(["rival.test"], 2)).toEqual({
    credits: 14.3244,
    toolCredits: 14.3244,
    aiCredits: 0,
    maxCredits: 58.7604,
    llmCalls: 0,
    aiEstimated: true,
    competitorSizeUncertain: true,
  });
});

it("uses validated business details when the model text is unusable", async () => {
  const details = {
    about: "Pots for houseplants.",
    competitors: ["pots.test"],
    brandTerms: [],
  };
  const llm = vi.fn<TextLlm>().mockResolvedValue({
    text: "unusable model text",
    json: details,
    model: "fixture",
  });
  await expect(
    draftBusiness("example.test", async () => "Homepage", llm),
  ).resolves.toEqual({ ...details, warning: "" });
  expect(llm).toHaveBeenCalledTimes(1);
});

it("keeps all required fields in a null-free structured setup reply", async () => {
  const json = {
    about: "Pots for shady rooms.",
    competitors: ["pots.test"],
    brandTerms: ["North Star"],
  };
  const llm = vi.fn<TextLlm>().mockResolvedValue({
    text: "unusable model text",
    json,
    model: "fixture",
  });
  await expect(
    draftBusiness("example.test", async () => "Homepage", llm),
  ).resolves.toEqual({ ...json, warning: "" });
  expect(llm).toHaveBeenCalledTimes(1);
});

it("requests a structural setup schema within the delivery limit", () => {
  expectStructuralSchema(setupDraftRequest("example.test", "Homepage").schema);
});

it("keeps valid setup items and warns about semantically invalid items", async () => {
  const llm = vi.fn<TextLlm>().mockResolvedValue({
    text: "unusable model text",
    json: {
      about: "Pots for shady rooms.",
      competitors: ["rival.test", "example.test", "rival.test"],
      brandTerms: ["Pots", ""],
    },
    model: "fixture",
  });
  await expect(
    draftBusiness("example.test", async () => "Homepage", llm),
  ).resolves.toMatchObject({
    about: "Pots for shady rooms.",
    competitors: ["rival.test"],
    brandTerms: ["Pots"],
    warning: expect.stringContaining("Dropped 3 setup items"),
  });
});

it("estimates one competitor and SERP check without charging for a cached own pull", () => {
  const quote = keywordGapEstimate(["rival.test"], 1, {
    ownFirstPullCached: true,
  });
  expect(quote.maxCredits).toBeCloseTo(37.6602);
  expect(quote.credits).toBeLessThan(quote.maxCredits);
});

it("accepts first-research scope overrides in both entry points", () => {
  const overrides = {
    confirmed: true,
    competitors: ["second.test"],
    barrierTop: 1,
  };
  expect(
    researchRunInput.parse({ ...overrides, projectId: "default" }),
  ).toMatchObject(overrides);
  expect(researchRunInput.parse({ ...overrides, attempt: "a" })).toMatchObject(
    overrides,
  );
  const defaults = researchRunInput.parse({
    confirmed: true,
    projectId: "default",
  });
  const project = {
    domain: "own.test",
    competitors: ["first.test", "second.test"],
  };
  expect(firstResearchScope(project, defaults)).toEqual({
    competitors: ["first.test", "second.test"],
    barrierTop: 5,
  });
  expect(
    firstResearchScope(
      project,
      researchRunInput.parse({ ...overrides, attempt: "a" }),
    ),
  ).toEqual({
    competitors: ["second.test"],
    barrierTop: 1,
  });
  expect(() =>
    firstResearchScope(project, { competitors: ["outsider.test"] }),
  ).toThrow("Project settings");
  expect(firstResearchEstimate(["first.test"], 1).credits).toBeLessThan(
    firstResearchEstimate(["first.test", "second.test"]).credits,
  );
});

it("prices only selected competitors using known counts, capped samples, and the fallback", () => {
  const counts = {
    "small.test": 20,
    "large.test": 10_000,
    "unselected.test": 900,
  };
  const options = { ownFirstPullCached: true, competitorKeywordCounts: counts };
  expect(keywordGapEstimate(["small.test"], 0, options)).toMatchObject({
    credits: 1.656,
    maxCredits: 33.12,
  });
  expect(
    keywordGapEstimate(["large.test", "new.test"], 0, options),
  ).toMatchObject({
    credits: 20.01,
    maxCredits: 49.68,
  });
});

it("quotes a range when a selected competitor has no stored size", () => {
  const competitor = ["rival.test"];
  const options = { ownFirstPullCached: true };
  expect(formatCreditEstimate(keywordGapEstimate(competitor, 0, options))).toBe(
    "3.45 – 33.12 credits (competitor size unknown)",
  );
  expect(formatCreditEstimate(keywordGapEstimate(competitor, 0))).toBe(
    "5.24 – 49.68 credits (competitor size unknown)",
  );
  expect(
    formatCreditEstimate(
      keywordGapEstimate([...competitor, "other.test"], 0, {
        ...options,
        competitorKeywordCounts: { "other.test": 20 },
      }),
    ),
  ).toBe("5.11 – 49.68 credits (competitor size unknown)");
});

it("keeps a typical quote when all selected counts are stored, including zero", () => {
  const quote = keywordGapEstimate(["rival.test", "empty.test"], 0, {
    ownFirstPullCached: true,
    competitorKeywordCounts: { "rival.test": 500, "empty.test": 0 },
  });
  expect(quote.credits).toBe(9.66);
  expect(formatCreditEstimate(quote)).toBe(
    "≈ 9.66 credits · up to 49.68 credits",
  );
});

it("keeps the manual setup warning when the structured reply has no usable description", async () => {
  const llm = vi.fn<TextLlm>().mockResolvedValue({
    model: "fixture",
    text: "fixture",
    json: { about: "", competitors: ["rival.test"], brandTerms: [] },
  });
  await expect(
    draftBusiness("example.test", async () => "Homepage", llm),
  ).resolves.toMatchObject({
    about: "",
    warning:
      "AI suggestions were unavailable. Enter the business details manually.",
  });
  expect(llm).toHaveBeenCalledTimes(1);
});

it.each([undefined, 30])(
  "budgets a second own-domain sample with saved keyword count %s",
  (ownKeywordCount) => {
    expect(
      keywordGapEstimate(
        ["first.test", "second.test", "third.test", "fourth.test"],
        2,
        { ownKeywordCount },
      ),
    ).toMatchObject({ credits: 24.6744, maxCredits: 108.4404 });
  },
);

it("starts a fresh setup attempt after its replacement run was cancelled", async () => {
  const config = settings.parse({ domain: "example.test" });
  const initial = await readSetup(async () => [], config);
  const values = { ...initial.values, about: "Roasted coffee", competitors: "rival.test" };
  const saved = { step: "research", values, pending: "replacement-attempt" };
  const sql: AppSql = async <Row extends SqlRow>(
    strings: TemplateStringsArray,
    ...params: SqlParam[]
  ) => {
    const statement = strings.join("?");
    let rows: SqlRow[] = [];
    if (statement.includes("SELECT state::text")) {
      rows = [{ state: JSON.stringify(saved), revision: 5, runId: "replacement" }];
    } else if (statement.includes("FROM workflow.workflow_runs") && params[0] === "replacement") {
      rows = [{ status: "cancelled", recent: true }];
    } else if (statement.includes("INSERT INTO setup")) {
      rows = [{ revision: 6 }];
    }
    return rows as Row[];
  };
  expect((await readSetup(sql, config)).pending).toBeUndefined();
  await expect(saveSetup(sql, config, setupUpdate.parse({
    ...saved,
    revision: 5,
    pending: "fresh-attempt",
  }))).resolves.toMatchObject({ pending: "fresh-attempt", revision: 6 });
});

it("reads the current shared setup run and its result", async () => {
  const { default: setupRun } = await import("../queries/setup-run.js");
  let status = "running";
  const result = { about: "Roasted coffee" };
  const sql: AppSql = async <Row extends SqlRow>(
    _statement: TemplateStringsArray,
    ...params: SqlParam[]
  ) => {
    const rows: SqlRow[] = params[0] === "replacement-attempt"
      ? [{
          runId: "replacement",
          status,
          result: JSON.stringify(result),
        }]
      : [];
    return rows as Row[];
  };
  await expect(setupRun.invoke({ attempt: "earlier-attempt" }, { sql }))
    .resolves.toEqual({ status: "unavailable" });
  await expect(setupRun.invoke({ attempt: "replacement-attempt" }, { sql }))
    .resolves.toEqual({ status: "running" });
  status = "cancelled";
  await expect(setupRun.invoke({ attempt: "replacement-attempt" }, { sql }))
    .resolves.toEqual({ status: "unavailable" });
  status = "completed";
  await expect(setupRun.invoke({ attempt: "replacement-attempt" }, { sql }))
    .resolves.toEqual({ status: "completed", result });
});
