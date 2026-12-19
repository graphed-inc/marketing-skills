import type { WarehouseRow, WarehouseValue } from "@graphed/cloud-sdk";
import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import {
  creativeStyles,
  hookTypes,
  type StoredConcepts,
  type Match,
  type Matrix,
} from "./analysis.js";
import type { CompetitorProjection } from "./competitor-summaries.js";
import type { CellDrafts, CellEvidence, GapMatrix, TopGaps } from "./gaps.js";
import type { Settings } from "./inputs.js";
import type { MappingBatch } from "./mapping-diagnostics.js";
import type { Profile, Voice } from "./research.js";
import type { SetupState } from "./setup.js";
import type { Ad } from "./sources.js";

export const schema = pgSchema("ad-spy");
export const dbHookType = schema.enum("hook_type", hookTypes);
export const dbCreativeStyle = schema.enum("creative_style", creativeStyles);
const instant = (name: string) =>
  timestamp(name, { withTimezone: true, mode: "string" });

export const setup = schema.table("setup", {
  id: text().primaryKey(),
  revision: integer().notNull(),
  state: jsonb().$type<SetupState>().notNull(),
  config: jsonb().$type<Settings>(),
  runId: text("run_id"),
});

export type RunKind =
  | "draft-brand"
  | "resolve-competitors"
  | "pull"
  | "daily-pull"
  | "retag"
  | "research"
  | "concepts";
export const runs = schema.table(
  "runs",
  {
    id: text().primaryKey(),
    kind: text().$type<RunKind>().notNull(),
    status: text()
      .$type<"running" | "completed" | "failed" | "cancelled">()
      .notNull(),
    attempt: text(),
    scheduledDay: text("scheduled_day"),
    startedAt: instant("started_at").notNull().defaultNow(),
    finishedAt: instant("finished_at"),
    result: jsonb().$type<WarehouseValue>(),
    error: text(),
  },
  (table) => [
    index("runs_started").on(table.startedAt),
    uniqueIndex("runs_attempt").on(table.attempt),
    uniqueIndex("runs_scheduled_day").on(table.scheduledDay),
  ],
);

export const mappingDiagnostics = schema.table(
  "mapping_diagnostics",
  {
    runId: text("run_id").notNull().references(() => runs.id),
    label: text().notNull(),
    batch: jsonb().$type<MappingBatch>().notNull(),
  },
  (table) => [primaryKey({ columns: [table.runId, table.label] })],
);

export const ads = schema.table(
  "ads",
  {
    id: text().primaryKey(),
    competitor: text().notNull(),
    platform: text().$type<Ad["platform"]>().notNull(),
    externalId: text("external_id").notNull(),
    advertiser: text().notNull(),
    libraryUrl: text("library_url"),
    firstSeenAt: instant("first_seen_at").notNull().defaultNow(),
    lastSeenAt: instant("last_seen_at").notNull().defaultNow(),
    active: boolean().notNull(),
    copy: text(),
    headline: text(),
    cta: text(),
    landingUrl: text("landing_url"),
    mediaType: text("media_type").notNull(),
    media: jsonb().$type<Ad["media"]>().notNull(),
    impressions: jsonb().$type<Ad["impressions"]>(),
    transcript: text(),
    raw: jsonb().$type<WarehouseValue>().notNull(),
    taggedAt: instant("tagged_at"),
    hook: text(),
    hookType: dbHookType("hook_type"),
    angle: text(),
    offer: text(),
    creativeStyle: dbCreativeStyle("creative_style"),
    audience: text(),
    emotions: text().array(),
    painPoints: text("pain_points").array(),
    benefits: text().array(),
    tags: text().array(),
  },
  (table) => [
    uniqueIndex("ads_source").on(
      table.competitor,
      table.platform,
      table.externalId,
    ),
    index("ads_first_seen").on(table.firstSeenAt),
    index("ads_filters").on(table.platform, table.active, table.hookType),
  ],
);

export type ResearchSnapshot = {
  profile: Profile;
  matrix: Matrix;
  voices: Voice[];
  voiceTags: Match[];
  adIds: string[];
  adTags: Match[];
  warnings: string[];
};

export const research = schema.table(
  "research",
  {
    runId: text("run_id")
      .primaryKey()
      .references(() => runs.id),
    brandDomain: text("brand_domain").notNull(),
    createdAt: instant("created_at").notNull().defaultNow(),
    snapshot: jsonb().$type<ResearchSnapshot>().notNull(),
  },
  (table) => [
    index("research_brand_created").on(table.brandDomain, table.createdAt),
  ],
);

export const concepts = schema.table(
  "concepts",
  {
    runId: text("run_id")
      .primaryKey()
      .references(() => runs.id),
    researchRunId: text("research_run_id")
      .notNull()
      .references(() => research.runId),
    persona: integer().notNull(),
    need: integer().notNull(),
    createdAt: instant("created_at").notNull().defaultNow(),
    content: jsonb().$type<StoredConcepts>().notNull(),
  },
  (table) => [
    index("concepts_cell").on(table.researchRunId, table.persona, table.need),
  ],
);

export const toolCache = schema.table(
  "tool_cache",
  {
    tool: text().notNull(),
    inputHash: text("input_hash").notNull(),
    input: jsonb().$type<WarehouseRow>().notNull(),
    result: jsonb().$type<WarehouseValue>().notNull(),
    expiresAt: instant("expires_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tool, table.inputHash] }),
    index("tool_cache_expires").on(table.expiresAt),
  ],
);

export const toolCalls = schema.table(
  "tool_calls",
  {
    id: text().primaryKey(),
    runId: text("run_id")
      .notNull()
      .references(() => runs.id),
    tool: text().notNull(),
    toolRunId: text("tool_run_id"),
    billedMicros: bigint("billed_micros", { mode: "number" }),
    estimated: boolean().default(false).notNull(),
    reconciledAt: instant("reconciled_at"),
    estimatedMicros: bigint("estimated_micros", { mode: "number" }).notNull(),
    status: text().$type<"reserved" | "completed" | "failed">().notNull(),
    calledAt: instant("called_at").defaultNow().notNull(),
  },
  (table) => [
    index("tool_calls_called").on(table.calledAt),
    index("tool_calls_run").on(table.runId),
    uniqueIndex("tool_calls_provider_run").on(table.toolRunId),
  ],
);

export const competitorSummaries = schema.table("competitor_summaries", {
  key: text().primaryKey(),
  content: jsonb().$type<CompetitorProjection>().notNull(),
});

export const researchProjections = schema.table("research_projections", {
  runId: text("run_id").primaryKey().references(() => research.runId),
  matrix: jsonb().$type<GapMatrix>().notNull(),
  topGaps: jsonb("top_gaps").$type<TopGaps>().notNull(),
});

export const researchCellProjections = schema.table(
  "research_cell_projections",
  {
    runId: text("run_id").notNull().references(() => research.runId),
    persona: integer().notNull(),
    need: integer().notNull(),
    evidence: jsonb().$type<CellEvidence>().notNull(),
    drafts: jsonb().$type<CellDrafts>().notNull(),
  },
  (table) => [primaryKey({ columns: [table.runId, table.persona, table.need] })],
);

/** Competitors whose ads changed since their totals were saved. */
export const competitorChanges = schema.table(
  "competitor_changes",
  {
    id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    competitor: text().notNull(),
  },
  (table) => [index("competitor_changes_competitor").on(table.competitor)],
);

/** Research changed since its gaps were saved. No persona means all of it. */
export const researchChanges = schema.table(
  "research_changes",
  {
    id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    runId: text("run_id").notNull(),
    persona: integer(),
    need: integer(),
  },
  (table) => [index("research_changes_run").on(table.runId)],
);
