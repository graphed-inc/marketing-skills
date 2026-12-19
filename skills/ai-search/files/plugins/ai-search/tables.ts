import type { WarehouseRow, WarehouseValue } from "@graphed/cloud-sdk";
import {
  bigint,
  boolean,
  foreignKey,
  index,
  integer,
  jsonb,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import type { Project, Prompt } from "./inputs.js";
import type { Analysis } from "./analyze.js";
import type { NormalizedAnswer } from "./engines.js";
import type { OverviewCounts, OverviewSlice } from "./overview-rollups.js";
import type { SetupState } from "./setup.js";

export const aiSearch = pgSchema("ai-search");

export const projects = aiSearch.table("projects", {
  id: text().primaryKey(),
  config: jsonb().$type<Omit<Project, "id">>().notNull(),
  overviewReady: boolean("overview_ready").notNull().default(false),
});

export const prompts = aiSearch.table(
  "prompts",
  {
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    id: text().notNull(),
    text: text().notNull(),
    textKey: text("text_key").notNull(),
    topic: text().notNull(),
    funnel: text().$type<Prompt["funnel"]>().notNull(),
    source: text().$type<Prompt["source"]>().notNull(),
    volume: integer(),
    active: boolean().notNull().default(true),
    removedAt: timestamp("removed_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.id] }),
    uniqueIndex("prompts_project_text").on(table.projectId, table.textKey),
  ],
);

export type CheckSummary = {
  attempted: number;
  answered: number;
  total: number;
  budgetStopped: boolean;
  named: number;
  factFlags: number;
  warnings?: string[];
};
export const checks = aiSearch.table(
  "checks",
  {
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    runId: text("run_id").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    total: integer().notNull(),
    summary: jsonb().$type<CheckSummary>(),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.runId] }),
    index("checks_project_started").on(table.projectId, table.startedAt),
  ],
);

export type AnswerData = NormalizedAnswer & Analysis;
export const answers = aiSearch.table(
  "answers",
  {
    projectId: text("project_id").notNull(),
    runId: text("run_id").notNull(),
    promptId: text("prompt_id").notNull(),
    engine: text().$type<Project["engines"][number]>().notNull(),
    promptText: text("prompt_text").notNull(),
    branded: boolean().notNull(),
    capturedAt: timestamp("captured_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    data: jsonb().$type<AnswerData>().notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.projectId, table.runId, table.promptId, table.engine],
    }),
    foreignKey({
      columns: [table.projectId, table.runId],
      foreignColumns: [checks.projectId, checks.runId],
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.projectId, table.promptId],
      foreignColumns: [prompts.projectId, prompts.id],
    }),
    index("answers_project_captured").on(table.projectId, table.capturedAt),
    index("answers_project_prompt_captured").on(
      table.projectId,
      table.promptId,
      table.capturedAt,
    ),
  ],
);

export const overviewRunStats = aiSearch.table(
  "overview_run_stats",
  {
    projectId: text("project_id").notNull(),
    runId: text("run_id").notNull(),
    engine: text().$type<Project["engines"][number]>().notNull(),
    firstCapturedAt: timestamp("first_captured_at", {
      withTimezone: true,
    }).notNull(),
    lastCapturedAt: timestamp("last_captured_at", {
      withTimezone: true,
    }).notNull(),
    latestPromptId: text("latest_prompt_id").notNull(),
    totals: jsonb().$type<OverviewCounts>().notNull(),
    slices: jsonb().$type<OverviewSlice[]>().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.runId, table.engine] }),
    foreignKey({
      columns: [table.projectId, table.runId],
      foreignColumns: [checks.projectId, checks.runId],
    }).onDelete("cascade"),
    index("overview_run_stats_project_captured").on(
      table.projectId,
      table.lastCapturedAt,
    ),
  ],
);

/** Checks whose answers changed since their totals were saved. */
export const overviewChanges = aiSearch.table(
  "overview_changes",
  {
    id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    projectId: text("project_id").notNull(),
    runId: text("run_id").notNull(),
    engine: text().notNull(),
  },
  (table) => [index("overview_changes_run").on(table.projectId, table.runId)],
);

export const toolCache = aiSearch.table(
  "tool_cache",
  {
    tool: text().notNull(),
    inputHash: text("input_hash").notNull(),
    input: jsonb().$type<WarehouseRow>().notNull(),
    result: jsonb().$type<WarehouseValue>().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tool, table.inputHash] }),
    index("tool_cache_expires").on(table.expiresAt),
  ],
);

export const toolCalls = aiSearch.table(
  "tool_calls",
  {
    id: text().primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    runId: text("run_id").notNull(),
    tool: text().notNull(),
    toolRunId: text("tool_run_id"),
    billedMicros: bigint("billed_micros", { mode: "number" }),
    estimated: boolean().default(false).notNull(),
    estimatedMicros: bigint("estimated_micros", { mode: "number" }).notNull(),
    status: text().$type<"reserved" | "completed" | "failed">().notNull(),
    calledAt: timestamp("called_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("tool_calls_project_called_at").on(table.projectId, table.calledAt),
    index("tool_calls_project_run_id").on(table.projectId, table.runId),
    uniqueIndex("tool_calls_provider_run").on(table.toolRunId),
  ],
);

export const setup = aiSearch.table("setup", {
  id: text().primaryKey(),
  revision: integer().notNull(),
  state: jsonb().$type<SetupState>().notNull(),
  runId: text("run_id"),
});
