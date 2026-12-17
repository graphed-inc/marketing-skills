CREATE SCHEMA "seo-writer";
--> statement-breakpoint
CREATE TABLE "seo-writer"."briefs" (
	"id" text PRIMARY KEY NOT NULL,
	"item_id" text NOT NULL,
	"result" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "seo-writer"."drafts" (
	"id" text PRIMARY KEY NOT NULL,
	"item_id" text NOT NULL,
	"brief_id" text NOT NULL,
	"version" integer NOT NULL,
	"result" jsonb NOT NULL,
	"remote_id" text,
	"remote_url" text,
	"remote_cms" text,
	"remote_connection" text,
	"push_attempt" text,
	"pushed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "seo-writer"."pages" (
	"project_id" text NOT NULL,
	"url" text NOT NULL,
	"title" text NOT NULL,
	"clicks" integer NOT NULL,
	"sources" jsonb NOT NULL,
	"collected_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pages_project_id_url_pk" PRIMARY KEY("project_id","url")
);
--> statement-breakpoint
CREATE TABLE "seo-writer"."profiles" (
	"project_id" text PRIMARY KEY NOT NULL,
	"voice" jsonb NOT NULL,
	"cms" text,
	"cms_connection" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "seo-writer"."queue" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"keyword" text NOT NULL,
	"metrics" jsonb NOT NULL,
	"source" text NOT NULL,
	"priority" integer DEFAULT 100 NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"last_error" text,
	"active_run" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "seo-writer"."runs" (
	"id" text PRIMARY KEY NOT NULL,
	"run_id" text NOT NULL,
	"project_id" text NOT NULL,
	"item_id" text,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"error" text,
	"scheduled_day" date,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "seo-writer"."setup" (
	"id" text PRIMARY KEY NOT NULL,
	"revision" integer NOT NULL,
	"state" jsonb NOT NULL,
	"run_id" text
);
--> statement-breakpoint
CREATE TABLE "seo-writer"."tool_cache" (
	"tool" text NOT NULL,
	"input_hash" text NOT NULL,
	"result" jsonb NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "tool_cache_tool_input_hash_pk" PRIMARY KEY("tool","input_hash")
);
--> statement-breakpoint
CREATE TABLE "seo-writer"."tool_calls" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"run_id" text NOT NULL,
	"tool" text NOT NULL,
	"estimated_micros" bigint NOT NULL,
	"billed_micros" bigint,
	"tool_run_id" text,
	"status" text NOT NULL,
	"called_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "seo-writer"."briefs" ADD CONSTRAINT "briefs_item_id_queue_id_fk" FOREIGN KEY ("item_id") REFERENCES "seo-writer"."queue"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seo-writer"."drafts" ADD CONSTRAINT "drafts_item_id_queue_id_fk" FOREIGN KEY ("item_id") REFERENCES "seo-writer"."queue"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seo-writer"."drafts" ADD CONSTRAINT "drafts_brief_id_briefs_id_fk" FOREIGN KEY ("brief_id") REFERENCES "seo-writer"."briefs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seo-writer"."pages" ADD CONSTRAINT "pages_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "seo-research"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seo-writer"."profiles" ADD CONSTRAINT "profiles_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "seo-research"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seo-writer"."queue" ADD CONSTRAINT "queue_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "seo-research"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seo-writer"."runs" ADD CONSTRAINT "runs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "seo-research"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seo-writer"."runs" ADD CONSTRAINT "runs_item_id_queue_id_fk" FOREIGN KEY ("item_id") REFERENCES "seo-writer"."queue"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seo-writer"."tool_calls" ADD CONSTRAINT "tool_calls_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "seo-research"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "briefs_item_time" ON "seo-writer"."briefs" USING btree ("item_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "drafts_item_version" ON "seo-writer"."drafts" USING btree ("item_id","version");--> statement-breakpoint
CREATE INDEX "queue_priority" ON "seo-writer"."queue" USING btree ("project_id","priority","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "queue_active_keyword" ON "seo-writer"."queue" USING btree ("project_id","keyword") WHERE "seo-writer"."queue"."removed_at" IS NULL;--> statement-breakpoint
CREATE INDEX "runs_project_time" ON "seo-writer"."runs" USING btree ("project_id","started_at");--> statement-breakpoint
CREATE UNIQUE INDEX "runs_scheduled_day" ON "seo-writer"."runs" USING btree ("project_id","scheduled_day");--> statement-breakpoint
CREATE INDEX "tool_calls_project_time" ON "seo-writer"."tool_calls" USING btree ("project_id","called_at");