CREATE SCHEMA "ai-search";
--> statement-breakpoint
CREATE TABLE "ai-search"."answers" (
	"project_id" text NOT NULL,
	"run_id" text NOT NULL,
	"prompt_id" text NOT NULL,
	"engine" text NOT NULL,
	"prompt_text" text NOT NULL,
	"branded" boolean NOT NULL,
	"captured_at" timestamp with time zone DEFAULT now() NOT NULL,
	"data" jsonb NOT NULL,
	CONSTRAINT "answers_project_id_run_id_prompt_id_engine_pk" PRIMARY KEY("project_id","run_id","prompt_id","engine")
);
--> statement-breakpoint
CREATE TABLE "ai-search"."checks" (
	"project_id" text NOT NULL,
	"run_id" text NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"total" integer NOT NULL,
	"summary" jsonb,
	CONSTRAINT "checks_project_id_run_id_pk" PRIMARY KEY("project_id","run_id")
);
--> statement-breakpoint
CREATE TABLE "ai-search"."projects" (
	"id" text PRIMARY KEY NOT NULL,
	"config" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai-search"."prompts" (
	"project_id" text NOT NULL,
	"id" text NOT NULL,
	"text" text NOT NULL,
	"text_key" text NOT NULL,
	"topic" text NOT NULL,
	"funnel" text NOT NULL,
	"source" text NOT NULL,
	"volume" integer,
	"active" boolean DEFAULT true NOT NULL,
	"removed_at" timestamp with time zone,
	CONSTRAINT "prompts_project_id_id_pk" PRIMARY KEY("project_id","id")
);
--> statement-breakpoint
CREATE TABLE "ai-search"."setup" (
	"id" text PRIMARY KEY NOT NULL,
	"revision" integer NOT NULL,
	"state" jsonb NOT NULL,
	"run_id" text
);
--> statement-breakpoint
CREATE TABLE "ai-search"."tool_cache" (
	"tool" text NOT NULL,
	"input_hash" text NOT NULL,
	"input" jsonb NOT NULL,
	"result" jsonb NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "tool_cache_tool_input_hash_pk" PRIMARY KEY("tool","input_hash")
);
--> statement-breakpoint
CREATE TABLE "ai-search"."tool_calls" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"run_id" text NOT NULL,
	"tool" text NOT NULL,
	"tool_run_id" text,
	"billed_micros" bigint,
	"estimated_micros" bigint NOT NULL,
	"status" text NOT NULL,
	"called_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ai-search"."answers" ADD CONSTRAINT "answers_project_id_run_id_checks_project_id_run_id_fk" FOREIGN KEY ("project_id","run_id") REFERENCES "ai-search"."checks"("project_id","run_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai-search"."answers" ADD CONSTRAINT "answers_project_id_prompt_id_prompts_project_id_id_fk" FOREIGN KEY ("project_id","prompt_id") REFERENCES "ai-search"."prompts"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai-search"."checks" ADD CONSTRAINT "checks_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "ai-search"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai-search"."prompts" ADD CONSTRAINT "prompts_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "ai-search"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai-search"."tool_calls" ADD CONSTRAINT "tool_calls_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "ai-search"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "answers_project_captured" ON "ai-search"."answers" USING btree ("project_id","captured_at");--> statement-breakpoint
CREATE INDEX "answers_project_prompt_captured" ON "ai-search"."answers" USING btree ("project_id","prompt_id","captured_at");--> statement-breakpoint
CREATE INDEX "checks_project_started" ON "ai-search"."checks" USING btree ("project_id","started_at");--> statement-breakpoint
CREATE UNIQUE INDEX "prompts_project_text" ON "ai-search"."prompts" USING btree ("project_id","text_key");--> statement-breakpoint
CREATE INDEX "tool_cache_expires" ON "ai-search"."tool_cache" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "tool_calls_project_called_at" ON "ai-search"."tool_calls" USING btree ("project_id","called_at");--> statement-breakpoint
CREATE INDEX "tool_calls_project_run_id" ON "ai-search"."tool_calls" USING btree ("project_id","run_id");--> statement-breakpoint
CREATE UNIQUE INDEX "tool_calls_provider_run" ON "ai-search"."tool_calls" USING btree ("tool_run_id");