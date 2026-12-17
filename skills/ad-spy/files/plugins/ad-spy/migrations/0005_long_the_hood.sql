CREATE TABLE "ad-spy"."competitor_summaries" (
	"key" text PRIMARY KEY NOT NULL,
	"content" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ad-spy"."research_cell_projections" (
	"run_id" text NOT NULL,
	"persona" integer NOT NULL,
	"need" integer NOT NULL,
	"evidence" jsonb NOT NULL,
	"drafts" jsonb NOT NULL,
	CONSTRAINT "research_cell_projections_run_id_persona_need_pk" PRIMARY KEY("run_id","persona","need")
);
--> statement-breakpoint
CREATE TABLE "ad-spy"."research_projections" (
	"run_id" text PRIMARY KEY NOT NULL,
	"matrix" jsonb NOT NULL,
	"top_gaps" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ad-spy"."research_cell_projections" ADD CONSTRAINT "research_cell_projections_run_id_research_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "ad-spy"."research"("run_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad-spy"."research_projections" ADD CONSTRAINT "research_projections_run_id_research_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "ad-spy"."research"("run_id") ON DELETE no action ON UPDATE no action;