import {
  bigint,
  boolean,
  index,
  jsonb,
  pgSchema,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import type { WarehouseValue } from "@graphed/cloud-sdk";
import type { AdsMutate, AdsMutateResult } from "./ads-writer.js";
import type {
  Change,
  Evidence,
  Overview,
  ProposalStatus,
  SearchTerm,
} from "./domain-shared.js";
import type { Settings } from "./settings-shared.js";
import type { SetupStep } from "./setup-shared.js";

export const schema = pgSchema("google-ads");
const createdAt = () =>
  timestamp("created_at", { withTimezone: true, mode: "string" })
    .notNull()
    .defaultNow();

export const setup = schema.table("setup", {
  id: text().primaryKey(),
  step: text().$type<SetupStep>().notNull(),
  config: jsonb().$type<Settings>().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" })
    .notNull()
    .defaultNow(),
});

export const reviews = schema.table(
  "reviews",
  {
    id: text().primaryKey(),
    attempt: text().notNull().unique(),
    account: text().notNull(),
    start: text(),
    end: text(),
    scoreboard: jsonb().$type<Overview>(),
    terms: jsonb().$type<Pick<SearchTerm, "term" | "classification">[]>(),
    status: text().$type<"running" | "completed" | "failed">().notNull(),
    summary: text().notNull(),
    createdAt: createdAt(),
  },
  (table) => [index("reviews_account_date").on(table.account, table.createdAt)],
);

export const proposals = schema.table(
  "proposals",
  {
    id: text().primaryKey(),
    reviewId: text("review_id").references(() => reviews.id),
    attempt: text().notNull(),
    account: text().notNull(),
    fingerprint: text().notNull(),
    kind: text().$type<Change["kind"]>().notNull(),
    change: jsonb().$type<Change>().notNull(),
    reason: text().notNull(),
    evidence: jsonb().$type<Evidence>().notNull(),
    status: text().$type<ProposalStatus>().notNull(),
    guard: text(),
    createdAt: createdAt(),
  },
  (table) => [
    index("proposals_account_status_date").on(
      table.account,
      table.status,
      table.createdAt,
    ),
    uniqueIndex("proposals_attempt_fingerprint").on(
      table.attempt,
      table.fingerprint,
    ),
  ],
);

export const mutations = schema.table(
  "mutations",
  {
    id: text().primaryKey(),
    proposalId: text("proposal_id")
      .notNull()
      .references(() => proposals.id)
      .unique(),
    account: text().notNull(),
    kind: text().$type<Change["kind"]>().notNull(),
    status: text().$type<"applied" | "failed">().notNull(),
    request: jsonb().$type<AdsMutate>().notNull(),
    response: jsonb().$type<AdsMutateResult>().notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    index("mutations_account_date").on(table.account, table.createdAt),
  ],
);

export const toolCalls = schema.table(
  "tool_calls",
  {
    id: text().primaryKey(),
    runId: text("run_id").notNull(),
    tool: text().notNull(),
    fingerprint: text().notNull(),
    estimatedMicros: bigint("estimated_micros", { mode: "number" }).notNull(),
    billedMicros: bigint("billed_micros", { mode: "number" }),
    estimated: boolean().notNull().default(false),
    status: text().$type<"reserved" | "completed" | "failed">().notNull(),
    toolRunId: text("tool_run_id"),
    output: jsonb().$type<WarehouseValue>(),
    createdAt: createdAt(),
  },
  (table) => [index("tool_calls_date").on(table.createdAt)],
);
