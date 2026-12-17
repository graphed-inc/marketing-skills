import {
  boolean,
  index,
  integer,
  jsonb,
  pgSchema,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import type { AgentDecision } from "./agent.js";
import type { CampaignStats, DraftStatus, SendState } from "./domain-shared.js";
import type { ReplyMode } from "./playbook-shared.js";
import type { Settings, SetupStep } from "./settings-shared.js";

export const schema = pgSchema("outbound");
const time = (name: string) =>
  timestamp(name, { withTimezone: true, mode: "string" });

export const setup = schema.table("setup", {
  id: text().primaryKey(),
  step: text().$type<SetupStep>().notNull(),
  config: jsonb().$type<Settings>().notNull(),
  updatedAt: time("updated_at").notNull().defaultNow(),
});

export const campaigns = schema.table("campaigns", {
  id: text().primaryKey(),
  name: text().notNull(),
  status: integer(),
  stats: jsonb().$type<CampaignStats>().notNull(),
  mode: text().$type<ReplyMode>().notNull().default("draft"),
  managed: boolean().notNull().default(false),
  dailySendCap: integer("daily_send_cap").notNull().default(10),
  updatedAt: time("updated_at").notNull().defaultNow(),
});

export const leads = schema.table(
  "leads",
  {
    id: text().primaryKey(),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id),
    email: text().notNull(),
    firstName: text("first_name").notNull(),
    lastName: text("last_name").notNull(),
    companyName: text("company_name").notNull(),
    openCount: integer("open_count").notNull(),
    replyCount: integer("reply_count").notNull(),
    guard: text(),
  },
  (table) => [
    index("lead_email").on(table.email),
    index("lead_campaign").on(table.campaignId),
  ],
);

export const messages = schema.table(
  "messages",
  {
    id: text().primaryKey(),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id),
    threadId: text("thread_id").notNull(),
    leadId: text("lead_id"),
    leadEmail: text("lead_email").notNull(),
    mailbox: text().notNull(),
    from: text("from_email").notNull(),
    subject: text().notNull(),
    body: text().notNull(),
    direction: text().$type<"inbound" | "outbound">().notNull(),
    autoReply: boolean("auto_reply").notNull(),
    guard: text(),
    timestamp: time("timestamp").notNull(),
  },
  (table) => [
    index("message_thread_time").on(table.threadId, table.timestamp),
    index("message_campaign_time").on(table.campaignId, table.timestamp),
    index("message_lead_email").on(table.leadEmail),
  ],
);

export const playbooks = schema.table(
  "playbooks",
  {
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id),
    version: integer().notNull(),
    markdown: text().notNull(),
    createdAt: time("created_at").notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.campaignId, table.version] })],
);

export const drafts = schema.table(
  "drafts",
  {
    id: text().primaryKey(),
    messageId: text("message_id")
      .notNull()
      .references(() => messages.id)
      .unique(),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id),
    threadId: text("thread_id").notNull(),
    playbookVersion: integer("playbook_version").notNull(),
    subject: text().notNull().default(""),
    body: text().notNull().default(""),
    status: text().$type<DraftStatus>().notNull(),
    guard: text(),
    dealStatus: text("deal_status").$type<AgentDecision["deal_status"]>(),
    model: text(),
    billedMicros: integer("billed_micros"),
    estimated: boolean().notNull().default(false),
    createdAt: time("created_at").notNull().defaultNow(),
    updatedAt: time("updated_at").notNull().defaultNow(),
  },
  (table) => [index("draft_thread").on(table.threadId, table.createdAt)],
);

export const sends = schema.table(
  "sends",
  {
    attemptKey: text("attempt_key").primaryKey(),
    draftId: text("draft_id")
      .notNull()
      .references(() => drafts.id)
      .unique(),
    messageId: text("message_id")
      .notNull()
      .references(() => messages.id)
      .unique(),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id),
    threadId: text("thread_id").notNull(),
    recipient: text().notNull(),
    subject: text().notNull(),
    externalService: text("external_service").notNull(),
    origin: text().$type<"human" | "auto">().notNull(),
    state: text().$type<SendState>().notNull(),
    responseStatus: integer("response_status"),
    reason: text(),
    createdAt: time("created_at").notNull().defaultNow(),
    finishedAt: time("finished_at"),
  },
  (table) => [
    index("send_campaign_day").on(table.campaignId, table.createdAt),
    index("send_thread").on(table.threadId),
  ],
);

export const toolCalls = schema.table(
  "tool_calls",
  {
    id: text().primaryKey(),
    runId: text("run_id").notNull(),
    campaignId: text("campaign_id"),
    tool: text().notNull(),
    status: text().$type<"reserved" | "completed" | "failed">().notNull(),
    estimatedMicros: integer("estimated_micros").notNull(),
    billedMicros: integer("billed_micros"),
    estimated: boolean().notNull().default(false),
    toolRunId: text("tool_run_id"),
    result: jsonb().$type<{
      text: string;
      action: string;
      draftId: string | null;
      attempt: string;
    }>(),
    createdAt: time("created_at").notNull().defaultNow(),
  },
  (table) => [index("tool_call_day").on(table.createdAt)],
);
