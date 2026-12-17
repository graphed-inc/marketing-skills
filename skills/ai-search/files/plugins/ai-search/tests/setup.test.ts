import type { AppSql, SqlParam, SqlRow } from "@graphed/cloud-sdk";
import { expect, it } from "vitest";
import { firstCheckInput, initialSetup, setupTransition } from "../setup.js";
import { settings } from "../inputs.js";

const initial = initialSetup(settings.parse({}));
const site = {
  ...initial,
  values: { ...initial.values, domain: "north.example" },
};
it("requires the ordered setup steps and validates domain and brand", () => {
  expect(() =>
    setupTransition(initial, { ...initial, step: "prompts" }),
  ).toThrow();
  expect(() =>
    setupTransition(initial, { ...initial, step: "brand" }),
  ).toThrow();
  const draft = setupTransition(initial, { ...site, step: "brand-draft" });
  const brand = setupTransition(draft, { ...draft, step: "brand" });
  expect(brand.step).toBe("brand");
  expect(() => setupTransition(brand, { ...brand, step: "sources" })).toThrow();
  expect(
    setupTransition(brand, {
      ...brand,
      step: "sources",
      values: {
        ...brand.values,
        brand: "North Star",
        competitors: JSON.stringify([
          { name: "Rival", domain: "rival.example" },
          { name: "Other", domain: "other.example" },
        ]),
      },
    }).step,
  ).toBe("sources");
});
it("preserves the durable attempt for a paid step until its result or retry is saved", () => {
  const brand = { ...site, step: "brand-draft" as const };
  const pending = setupTransition(brand, { ...brand, pending: "draft-1" });
  expect(pending.pending).toBe("draft-1");
  expect(() =>
    setupTransition(pending, { ...pending, pending: "draft-2" }),
  ).toThrow();
  expect(
    firstCheckInput.safeParse({ attempt: "check-1", confirmed: false }).success,
  ).toBe(false);
  expect(
    firstCheckInput.safeParse({ attempt: "check-1", confirmed: true }).success,
  ).toBe(true);
});

it("supports manual prompts after skipping drafts and requires an active reviewed prompt", () => {
  const values = {
    ...site.values,
    brand: "North Star",
    competitors: JSON.stringify([
      { name: "Rival", domain: "rival.example" },
      { name: "Other", domain: "other.example" },
    ]),
  };
  const prompts = { step: "prompts" as const, values };
  const keywords = setupTransition(prompts, { ...prompts, step: "keywords" });
  const review = setupTransition(keywords, {
    ...keywords,
    step: "prompt-review",
  });
  expect(() =>
    setupTransition(review, {
      ...review,
      step: "check",
      values: {
        ...values,
        prompts: JSON.stringify([
          { text: "Which tool is best for agencies?", active: false },
        ]),
      },
    }),
  ).toThrow("active");
  expect(
    setupTransition(review, {
      ...review,
      step: "check",
      values: {
        ...values,
        prompts: JSON.stringify([{ text: "Which tool is best for agencies?" }]),
      },
    }).step,
  ).toBe("check");
});

it("saves a new prompts attempt after the previous attempt was consumed", async () => {
  const { saveSetup } = await import("../setup-storage.js");
  const saved = {
    ...site,
    step: "prompts" as const,
    pending: "ais-tm-prompts-1",
    values: {
      ...site.values,
      brand: "North Star",
      competitors: JSON.stringify([
        { name: "Rival", domain: "rival.example" },
        { name: "Other", domain: "other.example" },
      ]),
    },
  };
  const sql: AppSql = async <Row extends SqlRow>(
    statement: TemplateStringsArray,
  ) => {
    const query = statement.join("?");
    const rows: SqlRow[] = query.includes("SELECT state::text")
      ? [{ state: JSON.stringify(saved), revision: 5, runId: "wrun_consumed" }]
      : [{ revision: 6 }];
    return rows as Row[];
  };
  await expect(
    saveSetup(sql, settings.parse({}), { ...saved, revision: 5 }),
  ).rejects.toThrow("This setup attempt was already used");
  await expect(
    saveSetup(sql, settings.parse({}), {
      ...saved,
      pending: "ais-tm-prompts-2",
      revision: 5,
    }),
  ).resolves.toMatchObject({ pending: "ais-tm-prompts-2", revision: 6 });
});

const north = {
  ...site,
  step: "prompts" as const,
  pending: "prompts-1",
  values: {
    ...site.values,
    brand: "North Star",
    competitors: JSON.stringify([
      { name: "Rival", domain: "rival.example" },
      { name: "Other", domain: "other.example" },
    ]),
  },
};

/** Saved setup whose attempt "prompts-1" was claimed by a run in this state. */
const claimedSetup = (status: string, recent = true): AppSql => {
  const { pending, ...state } = north;
  return async <Row extends SqlRow>(statement: TemplateStringsArray) => {
    const query = statement.join("?");
    const rows: SqlRow[] = query.includes("SELECT state::text")
      ? [
          {
            state: JSON.stringify({ ...state, consumedAttempt: pending }),
            revision: 5,
            runId: "wrun_1",
          },
        ]
      : query.includes("workflow.workflow_runs")
        ? [{ status, recent }]
        : [{ revision: 6 }];
    return rows as Row[];
  };
};

it.each(["pending", "running", "completed"])(
  "reconnects to a claimed setup run that is %s",
  async (status) => {
    const { readSetup } = await import("../setup-storage.js");
    await expect(
      readSetup(claimedSetup(status), settings.parse({})),
    ).resolves.toMatchObject({ step: "prompts", pending: "prompts-1" });
  },
);

it("starts no second setup run while the first is still running", async () => {
  const { saveSetup } = await import("../setup-storage.js");
  const save = (sql: AppSql, change: object) =>
    saveSetup(sql, settings.parse({}), {
      ...north,
      pending: undefined,
      revision: 5,
      ...change,
    });
  const running = claimedSetup("running");
  await expect(save(running, { pending: "prompts-2" })).rejects.toThrow();
  await expect(save(running, {})).rejects.toThrow(
    "Wait for the current setup run to finish",
  );
  // Its own result moves setup on, even if the run is still closing.
  await expect(save(running, { step: "keywords" })).resolves.toMatchObject({
    step: "keywords",
  });
  // A finished run whose result was no use can be set aside.
  await expect(save(claimedSetup("completed"), {})).resolves.toMatchObject({
    revision: 6,
  });
});

it.each([
  ["failed", true],
  ["cancelled", true],
  ["running", false],
])("allows a fresh attempt after a %s run (recent: %s)", async (status, recent) => {
  const { readSetup, saveSetup } = await import("../setup-storage.js");
  const sql = claimedSetup(status, recent);
  expect((await readSetup(sql, settings.parse({}))).pending).toBeUndefined();
  await expect(
    saveSetup(sql, settings.parse({}), {
      ...north,
      pending: "prompts-2",
      revision: 5,
    }),
  ).resolves.toMatchObject({ pending: "prompts-2" });
});

it("reads the current shared setup run and its result", async () => {
  const { default: setupRun } = await import("../queries/setup-run.js");
  let status = "running";
  const result = { about: "Roasted coffee" };
  const sql: AppSql = async <Row extends SqlRow>(
    _statement: TemplateStringsArray,
    ...params: SqlParam[]
  ) => {
    const rows: SqlRow[] = params.includes("replacement-attempt")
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
