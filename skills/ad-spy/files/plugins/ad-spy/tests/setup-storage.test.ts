import type { AppSql } from "@graphed/cloud-sdk";
import { drizzle } from "drizzle-orm/pg-proxy";
import { expect, it } from "vitest";
import { z } from "zod";
import { settings } from "../inputs.js";
import { initialSetup } from "../setup.js";
import { claimSetupRun, readSetup, readSetupConfig, saveSetup } from "../setup-storage.js";

it("reopens a persisted setup attempt and restricts claims to its Run", async () => {
  const config = settings.parse({});
  const state = initialSetup(config);
  const persisted = {
    state: JSON.stringify(state),
    revision: 0,
    runId: z.string().nullable().parse(null),
  };
  const db = drizzle(async (sql, params) => {
    if (sql.startsWith("select") && sql.includes('"ad-spy"."setup"')) {
      return {
        rows: [
          [
            "install",
            persisted.revision,
            persisted.state,
            null,
            persisted.runId,
          ],
        ],
      };
    }
    if (sql.startsWith("select") && sql.includes('"ad-spy"."runs"')) {
      return { rows: [] };
    }
    if (sql.startsWith('update "ad-spy"."setup" set "revision"')) {
      const [revision, state] = z
        .tuple([z.number(), z.string()])
        .rest(z.json())
        .parse(params);
      persisted.revision = revision;
      persisted.state = state;
      return { rows: [["install", revision, state, null, null]] };
    }
    if (sql.startsWith('update "ad-spy"."setup" set "run_id"')) {
      persisted.runId = z.string().parse(params[0]);
      return { rows: [] };
    }
    throw new Error("Unexpected setup SQL");
  });
  const ctx = { settings: config, db, sql: async () => [] };
  const confirmed = await saveSetup(ctx, {
    ...state,
    revision: 0,
    pending: "draft-1",
    values: { ...state.values, brand: { domain: "example.com", name: "" } },
  });
  expect(confirmed.revision).toBe(1);
  expect(await readSetup(ctx)).toMatchObject({
    step: "brand",
    revision: 1,
    pending: "draft-1",
  });
  await expect(
    claimSetupRun(db, "brand", "different-key", "run-1"),
  ).rejects.toThrow("confirm");
  expect(await claimSetupRun(db, "brand", "draft-1", "run-1")).toMatchObject({
    brand: { domain: "example.com" },
  });
  await expect(claimSetupRun(db, "brand", "draft-1", "run-2")).rejects.toThrow(
    "confirm",
  );
  await expect(
    claimSetupRun(db, "brand", "draft-1", "run-1"),
  ).resolves.toBeDefined();
});

it("releases a setup attempt only after the durable workflow is cancelled", async () => {
  const config = settings.parse({});
  const state = {
    ...initialSetup(config),
    values: {
      ...initialSetup(config).values,
      brand: { domain: "example.com", name: "" },
    },
    pending: "draft-1",
  };
  const now = new Date().toISOString();
  let workflowStatus = "running";
  const db = drizzle(async (statement) => {
    if (
      statement.startsWith("select") &&
      statement.includes('"ad-spy"."setup"')
    )
      return { rows: [["install", 1, JSON.stringify(state), null, "run-1"]] };
    if (statement.startsWith("select") && statement.includes('"ad-spy"."runs"'))
      return {
        rows: [
          [
            "run-1",
            "draft-brand",
            "running",
            "draft-1",
            null,
            now,
            null,
            null,
            null,
          ],
        ],
      };
    if (statement.startsWith('update "ad-spy"."runs"')) return { rows: [] };
    if (statement.startsWith('update "ad-spy"."setup"'))
      return { rows: [["install", 2, JSON.stringify(state), null, null]] };
    throw new Error("Unexpected setup SQL");
  });
  const sql = async (...[strings, runId]: Parameters<AppSql>) => {
    expect(strings[0]).toContain("workflow.workflow_runs");
    expect(runId).toBe("run-1");
    return [{ status: workflowStatus }];
  };
  const ctx = { settings: config, db, sql };
  const update = { ...state, pending: undefined, revision: 1 };
  await expect(saveSetup(ctx, update)).rejects.toThrow(
    "Wait for the current setup Run",
  );
  await expect(readSetupConfig(ctx, true)).resolves.toMatchObject({
    attemptRun: { status: "running" },
  });
  workflowStatus = "cancelled";
  await expect(readSetupConfig(ctx, true)).resolves.toMatchObject({
    attemptRun: { status: "cancelled", error: "Run cancelled" },
  });
  await expect(saveSetup(ctx, update)).resolves.toMatchObject({
    revision: 2,
    pending: undefined,
  });
});

it("starts a new setup attempt once the Run that consumed the last one has finished", async () => {
  const config = settings.parse({});
  const state = {
    ...initialSetup(config),
    values: {
      ...initialSetup(config).values,
      brand: { domain: "example.com", name: "" },
    },
    pending: "draft-1",
  };
  const now = new Date().toISOString();
  const db = drizzle(async (statement, params) => {
    if (
      statement.startsWith("select") &&
      statement.includes('"ad-spy"."setup"')
    )
      return { rows: [["install", 1, JSON.stringify(state), null, "run-1"]] };
    if (statement.startsWith("select") && statement.includes('"ad-spy"."runs"'))
      return params.includes("draft-2")
        ? { rows: [] }
        : {
            rows: [
              [
                "run-1",
                "draft-brand",
                "completed",
                "draft-1",
                null,
                now,
                now,
                null,
                null,
              ],
            ],
          };
    if (statement.startsWith('update "ad-spy"."setup"'))
      return { rows: [["install", 2, JSON.stringify(state), null, null]] };
    throw new Error("Unexpected setup SQL");
  });
  const ctx = { settings: config, db, sql: async () => [] };
  await expect(
    saveSetup(ctx, { ...state, pending: "draft-2", revision: 1 }),
  ).resolves.toMatchObject({ revision: 2, pending: "draft-2" });
  await expect(
    saveSetup(ctx, { ...state, pending: "draft-1", revision: 1 }),
  ).rejects.toThrow("Use a new setup attempt key");
});

it("saves competitor and platform edits with a first-pull attempt", async () => {
  const config = settings.parse({
    brand: { domain: "example.com", name: "Brand" },
    competitors: [
      { domain: "one.com", name: "One", metaPageId: "123" },
      { domain: "two.com", name: "Two" },
    ],
    platforms: ["meta"],
  });
  const state = { ...initialSetup(config), step: "pull" as const };
  const revised = settings.parse({
    ...config,
    competitors: [config.competitors[0], { domain: "three.com", name: "Three" }],
    platforms: ["google"],
  });
  const db = drizzle(async (statement, params) => {
    if (statement.startsWith("select") && statement.includes('"ad-spy"."setup"'))
      return { rows: [["install", 1, JSON.stringify(state), JSON.stringify(config), null]] };
    if (statement.startsWith("select") && statement.includes('"ad-spy"."runs"'))
      return { rows: [] };
    if (statement.startsWith('update "ad-spy"."setup"')) {
      expect(params).toContain(JSON.stringify(revised));
      return { rows: [["install", 2, params[1], JSON.stringify(revised), null]] };
    }
    if (statement.includes("pg_advisory_xact_lock") ||
        statement.includes('"ad-spy"."ads"') ||
        statement.startsWith('delete from "ad-spy"."competitor_changes"') ||
        statement.startsWith('insert into "ad-spy"."competitor_summaries"'))
      return { rows: [] };
    throw new Error("Unexpected setup SQL");
  });
  const ctx = { settings: config, db, sql: async () => [] };
  await expect(
    saveSetup(ctx, {
      ...state, revision: 1, pending: "pull-1",
      values: { ...state.values, ...revised },
    }),
  ).resolves.toMatchObject({ step: "pull", revision: 2, pending: "pull-1", values: revised });
});
