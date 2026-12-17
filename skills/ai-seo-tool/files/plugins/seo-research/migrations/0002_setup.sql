ALTER TABLE "seo-research"."projects" ADD COLUMN "about" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "seo-research"."projects" ADD COLUMN "brand_terms" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "seo-research"."projects" ADD COLUMN "gsc_site" text DEFAULT 'auto';--> statement-breakpoint
ALTER TABLE "seo-research"."projects" ADD COLUMN "ga4_property" text DEFAULT 'auto';
--> statement-breakpoint
CREATE TABLE "seo-research"."setup" (
	"id" text PRIMARY KEY NOT NULL,
	"revision" integer NOT NULL,
	"state" jsonb NOT NULL,
	"run_id" text
);
--> statement-breakpoint
ALTER TABLE "seo-research"."reports" DROP CONSTRAINT "reports_project_id_run_id_pk";--> statement-breakpoint
ALTER TABLE "seo-research"."reports" ADD CONSTRAINT "reports_project_id_run_id_kind_pk" PRIMARY KEY("project_id","run_id","kind");
