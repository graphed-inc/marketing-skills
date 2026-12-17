CREATE TABLE "seo-research"."keyword_lists" (
	"project_id" text NOT NULL,
	"id" text NOT NULL,
	"name" text NOT NULL,
	"competitors" jsonb NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "keyword_lists_project_id_id_pk" PRIMARY KEY("project_id","id")
);
--> statement-breakpoint
CREATE TABLE "seo-research"."list_keywords" (
	"project_id" text NOT NULL,
	"list_id" text NOT NULL,
	"keyword" text NOT NULL,
	"metrics" jsonb NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "list_keywords_project_id_list_id_keyword_pk" PRIMARY KEY("project_id","list_id","keyword")
);
--> statement-breakpoint
CREATE TABLE "seo-research"."projects" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"domain" text NOT NULL,
	"competitors" jsonb NOT NULL,
	"location" integer NOT NULL,
	"language" text NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
DROP INDEX "seo-research"."reports_kind_domain_completed";--> statement-breakpoint
DROP INDEX "seo-research"."tool_calls_called_at";--> statement-breakpoint
DROP INDEX "seo-research"."tracked_market_keyword";--> statement-breakpoint
ALTER TABLE "seo-research"."reports" DROP CONSTRAINT "reports_pkey";--> statement-breakpoint
ALTER TABLE "seo-research"."daily_positions" ADD COLUMN "serp" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "seo-research"."reports" ADD COLUMN "project_id" text DEFAULT 'default' NOT NULL;--> statement-breakpoint
ALTER TABLE "seo-research"."reports" ADD CONSTRAINT "reports_project_id_run_id_pk" PRIMARY KEY("project_id","run_id");--> statement-breakpoint
ALTER TABLE "seo-research"."tool_calls" ADD COLUMN "project_id" text DEFAULT 'default' NOT NULL;--> statement-breakpoint
ALTER TABLE "seo-research"."tracked_keywords" ADD COLUMN "project_id" text DEFAULT 'default' NOT NULL;--> statement-breakpoint
ALTER TABLE "seo-research"."keyword_lists" ADD CONSTRAINT "keyword_lists_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "seo-research"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seo-research"."list_keywords" ADD CONSTRAINT "list_keywords_project_id_list_id_keyword_lists_project_id_id_fk" FOREIGN KEY ("project_id","list_id") REFERENCES "seo-research"."keyword_lists"("project_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "reports_project_kind_completed" ON "seo-research"."reports" USING btree ("project_id","kind","completed_at");--> statement-breakpoint
CREATE INDEX "tool_calls_project_called_at" ON "seo-research"."tool_calls" USING btree ("project_id","called_at");--> statement-breakpoint
CREATE UNIQUE INDEX "tracked_project_keyword" ON "seo-research"."tracked_keywords" USING btree ("project_id","domain","location","language","keyword");