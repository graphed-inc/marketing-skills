import {
  bigint,
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import type { WarehouseValue } from "@graphed/cloud-sdk";
import type { Brief } from "./brief.js";
import type { Draft } from "./draft.js";
import type { Voice } from "./inputs.js";
import type { Page } from "./pages.js";
import type { KeywordMetrics } from "./sources.js";
import type { SetupState } from "./setup.js";
import { projects } from "@graphed-plugins/seo-research/tables";

export {
  projects,
  keywordLists,
  listKeywords,
  reports,
} from "@graphed-plugins/seo-research/tables";

export const writer = pgSchema("seo-writer");
const time = (name: string) =>
  timestamp(name, { withTimezone: true, mode: "string" })
    .defaultNow()
    .notNull();

export const profiles = writer.table("profiles", {
  projectId: text("project_id")
    .primaryKey()
    .references(() => projects.id),
  voice: jsonb().$type<Voice & { dailyDrafts?: number }>().notNull(),
  cms: text().$type<"none" | "ghost" | "wordpress">(),
  cmsConnection: text("cms_connection"),
  updatedAt: time("updated_at"),
});

export const queue = writer.table(
  "queue",
  {
    id: text().primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    keyword: text().notNull(),
    metrics: jsonb().$type<KeywordMetrics>().notNull(),
    source: text().$type<"manual" | "list" | "shortlist">().notNull(),
    priority: integer().default(100).notNull(),
    status: text()
      .$type<"queued" | "briefed" | "drafted" | "pushed" | "failed">()
      .default("queued")
      .notNull(),
    lastError: text("last_error"),
    activeRun: text("active_run"),
    createdAt: time("created_at"),
    updatedAt: time("updated_at"),
    removedAt: timestamp("removed_at", { withTimezone: true, mode: "string" }),
  },
  (table) => [
    index("queue_priority").on(
      table.projectId,
      table.priority,
      table.createdAt,
    ),
    uniqueIndex("queue_active_keyword")
      .on(table.projectId, table.keyword)
      .where(sql`${table.removedAt} IS NULL`),
  ],
);

export const briefs = writer.table(
  "briefs",
  {
    id: text().primaryKey(),
    itemId: text("item_id")
      .notNull()
      .references(() => queue.id),
    result: jsonb().$type<Brief>().notNull(),
    createdAt: time("created_at"),
  },
  (table) => [index("briefs_item_time").on(table.itemId, table.createdAt)],
);

export const drafts = writer.table(
  "drafts",
  {
    id: text().primaryKey(),
    itemId: text("item_id")
      .notNull()
      .references(() => queue.id),
    briefId: text("brief_id")
      .notNull()
      .references(() => briefs.id),
    version: integer().notNull(),
    result: jsonb().$type<Draft>().notNull(),
    remoteId: text("remote_id"),
    remoteUrl: text("remote_url"),
    remoteCms: text("remote_cms"),
    remoteConnection: text("remote_connection"),
    pushAttempt: text("push_attempt"),
    pushedAt: timestamp("pushed_at", { withTimezone: true, mode: "string" }),
    createdAt: time("created_at"),
  },
  (table) => [
    uniqueIndex("drafts_item_version").on(table.itemId, table.version),
  ],
);

export const pages = writer.table(
  "pages",
  {
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    url: text().notNull(),
    title: text().notNull(),
    clicks: integer().notNull(),
    sources: jsonb().$type<Page["sources"]>().notNull(),
    collectedAt: time("collected_at"),
  },
  (table) => [primaryKey({ columns: [table.projectId, table.url] })],
);

export const runs = writer.table(
  "runs",
  {
    id: text().primaryKey(),
    runId: text("run_id").notNull(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    itemId: text("item_id").references(() => queue.id),
    kind: text()
      .$type<"voice" | "brief" | "draft" | "push" | "daily">()
      .notNull(),
    status: text()
      .$type<"running" | "completed" | "failed" | "budget">()
      .notNull(),
    error: text(),
    scheduledDay: date("scheduled_day"),
    startedAt: time("started_at"),
    finishedAt: timestamp("finished_at", {
      withTimezone: true,
      mode: "string",
    }),
  },
  (table) => [
    index("runs_project_time").on(table.projectId, table.startedAt),
    uniqueIndex("runs_scheduled_day").on(table.projectId, table.scheduledDay),
  ],
);

export const setup = writer.table("setup", {
  id: text().primaryKey(),
  revision: integer().notNull(),
  state: jsonb().$type<SetupState>().notNull(),
  runId: text("run_id"),
});

export const toolCache = writer.table(
  "tool_cache",
  {
    tool: text().notNull(),
    inputHash: text("input_hash").notNull(),
    result: jsonb().$type<WarehouseValue>().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.tool, table.inputHash] })],
);

export const toolCalls = writer.table(
  "tool_calls",
  {
    id: text().primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    runId: text("run_id").notNull(),
    tool: text().notNull(),
    estimatedMicros: bigint("estimated_micros", { mode: "number" }).notNull(),
    billedMicros: bigint("billed_micros", { mode: "number" }),
    estimated: boolean().default(false).notNull(),
    toolRunId: text("tool_run_id"),
    status: text().notNull(),
    calledAt: time("called_at"),
  },
  (table) => [
    index("tool_calls_project_time").on(table.projectId, table.calledAt),
  ],
);
