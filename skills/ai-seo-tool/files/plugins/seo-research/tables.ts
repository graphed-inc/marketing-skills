import { sql } from "drizzle-orm";
import type { WarehouseRow, WarehouseValue } from "@graphed/cloud-sdk";
import {
  bigint,
  boolean,
  date,
  doublePrecision,
  index,
  foreignKey,
  uniqueIndex,
  integer,
  jsonb,
  pgSchema,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

export const seo = pgSchema("seo-research");

export const projects = seo.table("projects", {
  id: text().primaryKey(),
  name: text().notNull(),
  domain: text().notNull(),
  competitors: jsonb().$type<string[]>().notNull(),
  location: integer().notNull(),
  language: text().notNull(),
  about: text().default("").notNull(),
  brandTerms: jsonb("brand_terms").$type<string[]>().default([]).notNull(),
  gscSite: text("gsc_site").default("auto"),
  ga4Property: text("ga4_property").default("auto"),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
});

export const keywordLists = seo.table(
  "keyword_lists",
  {
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    id: text().notNull(),
    name: text().notNull(),
    competitors: jsonb().$type<string[]>().notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [primaryKey({ columns: [table.projectId, table.id] })],
);

export const listKeywords = seo.table(
  "list_keywords",
  {
    projectId: text("project_id").notNull(),
    listId: text("list_id").notNull(),
    keyword: text().notNull(),
    metrics: jsonb().$type<WarehouseRow>().notNull(),
    addedAt: timestamp("added_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.listId, table.keyword] }),
    foreignKey({
      columns: [table.projectId, table.listId],
      foreignColumns: [keywordLists.projectId, keywordLists.id],
    }).onDelete("cascade"),
  ],
);

export const reports = seo.table(
  "reports",
  {
    runId: text("run_id").notNull(),
    projectId: text("project_id").default("default").notNull(),
    kind: text().notNull(),
    domain: text(),
    input: jsonb().$type<WarehouseRow>().notNull(),
    result: jsonb().$type<WarehouseValue>().notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.runId, table.kind] }),
    index("reports_project_kind_completed").on(
      table.projectId,
      table.kind,
      table.completedAt,
    ),
  ],
);

export const trackedKeywords = seo.table(
  "tracked_keywords",
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    projectId: text("project_id").default("default").notNull(),
    domain: text().notNull(),
    keyword: text().notNull(),
    location: integer().notNull(),
    language: text().notNull(),
  },
  (table) => [
    uniqueIndex("tracked_project_keyword").on(
      table.projectId,
      table.domain,
      table.location,
      table.language,
      table.keyword,
    ),
  ],
);

export const dailyPositions = seo.table(
  "daily_positions",
  {
    trackedId: integer("tracked_id")
      .notNull()
      .references(() => trackedKeywords.id, { onDelete: "cascade" }),
    day: date().notNull(),
    serp: jsonb().$type<WarehouseRow[]>().default([]).notNull(),
    position: integer(),
    url: text(),
    depth: integer().notNull(),
    competitors: jsonb().$type<Record<string, number | null>>().notNull(),
  },
  (table) => [primaryKey({ columns: [table.trackedId, table.day] })],
);

export const toolCache = seo.table(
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

export const keywordCountObservations = seo.table(
  "keyword_count_observations",
  {
    domain: text().notNull(),
    location: integer().notNull(),
    language: text().notNull(),
    source: text().notNull(),
    filters: jsonb().notNull(),
    inputHash: text("input_hash").notNull(),
    count: doublePrecision(),
    recency: timestamp({ withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({
      columns: [
        table.domain,
        table.location,
        table.language,
        table.source,
        table.filters,
        table.inputHash,
      ],
    }),
    index("keyword_count_latest")
      .on(
        table.domain,
        table.location,
        table.language,
        table.source,
        table.filters,
        table.recency.desc(),
      )
      .where(sql`${table.count} IS NOT NULL`),
  ],
);

export const keywordCountBackfills = seo.table(
  "keyword_count_backfills",
  {
    domain: text().notNull(),
    location: integer().notNull(),
    language: text().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.domain, table.location, table.language] }),
  ],
);

/** Domains whose reports or cached results changed since their counts were saved. */
export const keywordCountChanges = seo.table(
  "keyword_count_changes",
  {
    id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    domain: text().notNull(),
    location: text().notNull(),
    language: text().notNull(),
  },
  (table) => [index("keyword_count_changes_domain").on(table.domain)],
);

export const toolCalls = seo.table(
  "tool_calls",
  {
    toolRunId: text("tool_run_id").primaryKey(),
    projectId: text("project_id").default("default").notNull(),
    runId: text("run_id").notNull(),
    tool: text().notNull(),
    billedMicros: bigint("billed_micros", { mode: "number" }),
    estimated: boolean().default(false).notNull(),
    calledAt: timestamp("called_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("tool_calls_project_called_at").on(table.projectId, table.calledAt),
    index("tool_calls_run_id").on(table.runId),
  ],
);

export const setup = seo.table("setup", {
  id: text().primaryKey(),
  revision: integer().notNull(),
  state: jsonb().$type<import("./setup.js").SeoSetup>().notNull(),
  runId: text("run_id"),
});
