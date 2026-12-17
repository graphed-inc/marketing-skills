import type { AppSql, SqlParam, SqlRow } from "@graphed/cloud-sdk";
import { expect, it } from "vitest";
import { settings } from "../inputs.js";
import { initialSetup } from "../setup.js";
import { readSetup, saveSetup } from "../setup-storage.js";
import { briefResponse } from "./fixtures.js";
import { setupFixture } from "./setup-fixtures.js";

it("starts a new setup attempt once the Run that consumed the last one has finished", async () => {
  const config = settings.parse({ projectId: "default" });
  const stored = {
    ...initialSetup(config),
    step: "brief" as const,
    pending: "brief-1",
  };
  const row = { state: JSON.stringify(stored), revision: 3, runId: "run-1" };
  let runStatus = "completed";
  const sql: AppSql = async <Row extends SqlRow>(
    statement: TemplateStringsArray,
    ...params: SqlParam[]
  ) => {
    const query = statement.join("?");
    const result: SqlRow[] = query.includes("pg_advisory_xact_lock")
      ? []
      : query.includes('FROM "seo-writer".setup')
        ? [row]
        : query.includes('FROM "seo-writer".runs')
          ? [{ runId: "run-1", status: runStatus, error: null }]
          : query.includes('"seo-research".projects')
            ? [
                {
                  id: "default",
                  domain: "example.com",
                  location: 2840,
                  language: "en",
                  gscSite: null,
                },
              ]
            : query.includes('INSERT INTO "seo-writer".setup')
              ? (Object.assign(row, {
                  revision: Number(params[0]),
                  state: String(params[1]),
                  runId: null,
                }),
                [])
              : [];
    return result as Row[];
  };
  const update = { ...stored, pending: "brief-2", revision: 3 };
  runStatus = "running";
  await expect(saveSetup(sql, config, update)).rejects.toThrow(
    "The current step cannot start this Run",
  );
  runStatus = "completed";
  await expect(saveSetup(sql, config, update)).resolves.toMatchObject({
    step: "brief",
    pending: "brief-2",
    revision: 4,
  });
});

it.each([
  {
    selection: { source: "shortlist", keywords: ["plumber crm"] },
    existing: true,
    expectedStep: "draft",
  },
  {
    selection: { source: "manual", keywords: ["  Plumber   CRM  "] },
    existing: false,
    expectedStep: "brief",
  },
])(
  "continues setup with a $selection.source keyword and no paid brief Run",
  async ({ selection, existing, expectedStep }) => {
    const config = settings.parse({});
    const stored = { ...initialSetup(config), step: "keywords" as const };
    const row = { state: JSON.stringify(stored), revision: 2, runId: null };
    let item = existing ? "existing-item" : "";
    let added = 0;
    const sql: AppSql = async <Row extends SqlRow>(
      statement: TemplateStringsArray,
      ...params: SqlParam[]
    ) => {
      const query = statement.join("?");
      let result: SqlRow[] = [];
      if (query.includes('FROM "seo-writer".setup')) {
        result = [row];
      } else if (query.includes('"seo-research".projects')) {
        result = [
          {
            id: "default",
            domain: "example.com",
            location: 2840,
            language: "en",
            gscSite: null,
          },
        ];
      } else if (query.includes('"seo-research".reports')) {
        expect(existing).toBe(true);
        result = [
          {
            runId: "research-run",
            completedAt: "",
            result: JSON.stringify({ shortlist: [{ keyword: "plumber crm" }] }),
          },
        ];
      } else if (query.includes('INSERT INTO "seo-writer".queue') && !item) {
        expect(params).toContain("manual");
        expect(params).toContainEqual(
          expect.stringContaining('"keyword":"plumber crm"'),
        );
        item = "typed-item";
        added++;
        result = [{ id: item, keyword: "plumber crm" }];
      } else if (query.includes('SELECT id, keyword FROM "seo-writer".queue')) {
        result = [{ id: item, keyword: "plumber crm" }];
      } else if (query.includes('FROM "seo-writer".briefs')) {
        expect(params[0]).toBe(item);
        if (existing)
          result = [
            {
              id: "existing-brief",
              itemId: item,
              createdAt: "",
              result: JSON.stringify(briefResponse),
            },
          ];
      } else if (query.includes('INSERT INTO "seo-writer".setup')) {
        Object.assign(row, {
          revision: Number(params[0]),
          state: String(params[1]),
        });
      } else {
        expect(query).not.toContain('"seo-writer".runs');
      }
      return result as Row[];
    };
    const next = await saveSetup(sql, config, {
      ...stored,
      step: "brief",
      revision: 2,
      values: {
        ...stored.values,
        selection: JSON.stringify(selection),
        briefId: "client-brief",
      },
    });
    expect(next).toMatchObject({
      step: expectedStep,
      runId: null,
      values: {
        itemId: existing ? "existing-item" : "typed-item",
        briefId: existing ? "existing-brief" : "",
      },
    });
    expect(next.pending).toBeUndefined();
    expect(added).toBe(existing ? 0 : 1);

    if (existing) {
      // A wizard already left on the Brief step can pick up the saved brief.
      row.state = JSON.stringify({
        ...stored,
        step: "brief",
        values: { ...stored.values, itemId: item },
      });
      const resumed = await readSetup(sql, config);
      expect(resumed).toMatchObject({
        step: "draft",
        values: { briefId: "existing-brief" },
      });
      await expect(
        saveSetup(sql, config, {
          step: "draft",
          revision: resumed.revision,
          pending: "draft-attempt",
          values: resumed.values,
        }),
      ).resolves.toMatchObject({
        step: "draft",
        pending: "draft-attempt",
        values: { briefId: "existing-brief" },
      });
    }
  },
);

it.each([
  { step: "brief", hasDraft: false, expected: "draft" },
  { step: "brief", hasDraft: true, expected: null },
  { step: "draft", hasDraft: true, expected: null },
] as const)(
  "resumes $step at $expected when saved work supersedes the failed attempt (draft=$hasDraft)",
  async ({ step, hasDraft, expected }) => {
    const { config, sql } = setupFixture({ step, hasDraft });
    const result = await readSetup(sql, config);
    expect(result).toMatchObject({
      step: expected,
      runId: null,
      values: {
        briefId: "saved-brief",
        draftId: hasDraft ? "saved-draft" : "",
      },
    });
    expect(result.pending).toBeUndefined();
    if (hasDraft)
      expect(result.summary?.title).toBe("Houseplant repotting guide");
  },
);

it("returns the latest brief failure for review instead of replaying the old attempt", async () => {
  const { config, sql } = setupFixture({
    hasBrief: false,
    hasDraft: false,
    run: {
      runId: "latest-run",
      status: "budget",
      error: "Daily budget reached",
    },
  });
  const result = await readSetup(sql, config);
  expect(result).toMatchObject({
    step: "brief",
    runId: "latest-run",
    runFailure: "Daily budget reached",
  });
  expect(result.pending).toBeUndefined();
});

it("reports a newer in-progress brief without replaying the failed attempt", async () => {
  const { config, sql } = setupFixture({
    hasBrief: false,
    hasDraft: false,
    run: { runId: "latest-run", status: "running", error: null },
  });
  const result = await readSetup(sql, config);
  expect(result).toMatchObject({
    step: "brief",
    runId: "latest-run",
    runFailure: null,
    externalRunInProgress: true,
  });
  expect(result.pending).toBeUndefined();
  await expect(
    saveSetup(sql, config, {
      step: result.step,
      values: result.values,
      revision: result.revision,
      pending: "retry-attempt",
    }),
  ).rejects.toThrow("Wait for the current Run to finish");
});

it.each(["cancelled", "failed", "completed"])(
  "lets setup start again after a newer run's workflow %s before saving its result",
  async (workflowStatus) => {
    const { config, sql } = setupFixture({
      hasBrief: false,
      hasDraft: false,
      run: {
        runId: "latest-run",
        status: "running",
        error: null,
        workflowStatus,
      },
    });
    const result = await readSetup(sql, config);
    expect(result).toMatchObject({
      step: "brief",
      runFailure: "The setup run ended before it finished.",
      externalRunInProgress: false,
    });
    expect(result.pending).toBeUndefined();
    await expect(
      saveSetup(sql, config, {
        step: result.step,
        values: result.values,
        revision: result.revision,
        pending: "retry-attempt",
      }),
    ).resolves.toMatchObject({ step: "brief", pending: "retry-attempt" });
  },
);
