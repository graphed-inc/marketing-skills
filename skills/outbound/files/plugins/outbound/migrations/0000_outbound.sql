CREATE SCHEMA "outbound";
--> statement-breakpoint
CREATE TABLE "outbound"."campaigns" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"status" integer,
	"stats" jsonb NOT NULL,
	"mode" text DEFAULT 'draft' NOT NULL,
	"managed" boolean DEFAULT false NOT NULL,
	"daily_send_cap" integer DEFAULT 10 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "outbound"."drafts" (
	"id" text PRIMARY KEY NOT NULL,
	"message_id" text NOT NULL,
	"campaign_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"playbook_version" integer NOT NULL,
	"subject" text DEFAULT '' NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"status" text NOT NULL,
	"guard" text,
	"deal_status" text,
	"model" text,
	"billed_micros" integer,
	"estimated" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "drafts_message_id_unique" UNIQUE("message_id")
);
--> statement-breakpoint
CREATE TABLE "outbound"."leads" (
	"id" text PRIMARY KEY NOT NULL,
	"campaign_id" text NOT NULL,
	"email" text NOT NULL,
	"first_name" text NOT NULL,
	"last_name" text NOT NULL,
	"company_name" text NOT NULL,
	"open_count" integer NOT NULL,
	"reply_count" integer NOT NULL,
	"guard" text
);
--> statement-breakpoint
CREATE TABLE "outbound"."messages" (
	"id" text PRIMARY KEY NOT NULL,
	"campaign_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"lead_id" text,
	"lead_email" text NOT NULL,
	"mailbox" text NOT NULL,
	"from_email" text NOT NULL,
	"subject" text NOT NULL,
	"body" text NOT NULL,
	"direction" text NOT NULL,
	"auto_reply" boolean NOT NULL,
	"guard" text,
	"timestamp" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "outbound"."playbooks" (
	"campaign_id" text NOT NULL,
	"version" integer NOT NULL,
	"markdown" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "playbooks_campaign_id_version_pk" PRIMARY KEY("campaign_id","version")
);
--> statement-breakpoint
CREATE TABLE "outbound"."sends" (
	"attempt_key" text PRIMARY KEY NOT NULL,
	"draft_id" text NOT NULL,
	"message_id" text NOT NULL,
	"campaign_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"recipient" text NOT NULL,
	"subject" text NOT NULL,
	"external_service" text NOT NULL,
	"origin" text NOT NULL,
	"state" text NOT NULL,
	"response_status" integer,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "sends_draft_id_unique" UNIQUE("draft_id"),
	CONSTRAINT "sends_message_id_unique" UNIQUE("message_id")
);
--> statement-breakpoint
CREATE TABLE "outbound"."setup" (
	"id" text PRIMARY KEY NOT NULL,
	"step" text NOT NULL,
	"config" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "outbound"."tool_calls" (
	"id" text PRIMARY KEY NOT NULL,
	"run_id" text NOT NULL,
	"campaign_id" text,
	"tool" text NOT NULL,
	"status" text NOT NULL,
	"estimated_micros" integer NOT NULL,
	"billed_micros" integer,
	"estimated" boolean DEFAULT false NOT NULL,
	"tool_run_id" text,
	"result" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "outbound"."drafts" ADD CONSTRAINT "drafts_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "outbound"."messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound"."drafts" ADD CONSTRAINT "drafts_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "outbound"."campaigns"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound"."leads" ADD CONSTRAINT "leads_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "outbound"."campaigns"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound"."messages" ADD CONSTRAINT "messages_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "outbound"."campaigns"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound"."playbooks" ADD CONSTRAINT "playbooks_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "outbound"."campaigns"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound"."sends" ADD CONSTRAINT "sends_draft_id_drafts_id_fk" FOREIGN KEY ("draft_id") REFERENCES "outbound"."drafts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound"."sends" ADD CONSTRAINT "sends_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "outbound"."messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound"."sends" ADD CONSTRAINT "sends_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "outbound"."campaigns"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "draft_thread" ON "outbound"."drafts" USING btree ("thread_id","created_at");--> statement-breakpoint
CREATE INDEX "lead_email" ON "outbound"."leads" USING btree ("email");--> statement-breakpoint
CREATE INDEX "lead_campaign" ON "outbound"."leads" USING btree ("campaign_id");--> statement-breakpoint
CREATE INDEX "message_thread_time" ON "outbound"."messages" USING btree ("thread_id","timestamp");--> statement-breakpoint
CREATE INDEX "message_campaign_time" ON "outbound"."messages" USING btree ("campaign_id","timestamp");--> statement-breakpoint
CREATE INDEX "message_lead_email" ON "outbound"."messages" USING btree ("lead_email");--> statement-breakpoint
CREATE INDEX "send_campaign_day" ON "outbound"."sends" USING btree ("campaign_id","created_at");--> statement-breakpoint
CREATE INDEX "send_thread" ON "outbound"."sends" USING btree ("thread_id");--> statement-breakpoint
CREATE INDEX "tool_call_day" ON "outbound"."tool_calls" USING btree ("created_at");