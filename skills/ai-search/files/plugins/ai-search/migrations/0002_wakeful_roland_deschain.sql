CREATE TABLE "ai-search"."overview_run_stats" (
	"project_id" text NOT NULL,
	"run_id" text NOT NULL,
	"engine" text NOT NULL,
	"first_captured_at" timestamp with time zone NOT NULL,
	"last_captured_at" timestamp with time zone NOT NULL,
	"latest_prompt_id" text NOT NULL,
	"totals" jsonb NOT NULL,
	"slices" jsonb NOT NULL,
	CONSTRAINT "overview_run_stats_project_id_run_id_engine_pk" PRIMARY KEY("project_id","run_id","engine")
);
--> statement-breakpoint
ALTER TABLE "ai-search"."projects" ADD COLUMN "overview_ready" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ai-search"."overview_run_stats" ADD CONSTRAINT "overview_run_stats_project_id_run_id_checks_project_id_run_id_fk" FOREIGN KEY ("project_id","run_id") REFERENCES "ai-search"."checks"("project_id","run_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "overview_run_stats_project_captured" ON "ai-search"."overview_run_stats" USING btree ("project_id","last_captured_at");