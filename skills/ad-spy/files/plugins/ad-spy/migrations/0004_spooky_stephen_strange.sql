CREATE TABLE "ad-spy"."mapping_diagnostics" (
	"run_id" text NOT NULL,
	"label" text NOT NULL,
	"batch" jsonb NOT NULL,
	CONSTRAINT "mapping_diagnostics_run_id_label_pk" PRIMARY KEY("run_id","label")
);
--> statement-breakpoint
ALTER TABLE "ad-spy"."mapping_diagnostics" ADD CONSTRAINT "mapping_diagnostics_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "ad-spy"."runs"("id") ON DELETE no action ON UPDATE no action;