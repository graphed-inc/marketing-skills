CREATE SCHEMA "enrichment";
--> statement-breakpoint
CREATE TABLE "enrichment"."cells" (
	"row_id" text NOT NULL,
	"column_id" text NOT NULL,
	"status" text NOT NULL,
	"value" text NOT NULL,
	"result" jsonb,
	"billed_micros" bigint DEFAULT 0 NOT NULL,
	"run_id" text NOT NULL,
	"attempt_key" text NOT NULL,
	"input_hash" text NOT NULL,
	"error" text,
	CONSTRAINT "cells_row_id_column_id_pk" PRIMARY KEY("row_id","column_id")
);
--> statement-breakpoint
CREATE TABLE "enrichment"."columns" (
	"id" text PRIMARY KEY NOT NULL,
	"sheet_id" text NOT NULL,
	"name" text NOT NULL,
	"position" integer NOT NULL,
	"kind" text NOT NULL,
	"config" jsonb NOT NULL,
	"preset_id" text,
	"auto_update" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "enrichment"."rows" (
	"id" text PRIMARY KEY NOT NULL,
	"sheet_id" text NOT NULL,
	"position" integer NOT NULL,
	"input" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "enrichment"."setup" (
	"id" text PRIMARY KEY NOT NULL,
	"step" text DEFAULT 'source' NOT NULL,
	"quote_secret" text NOT NULL,
	"sheet_id" text,
	"column_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"pending" jsonb,
	"active_run_id" text,
	"active_until" timestamp with time zone,
	"settings" jsonb
);
--> statement-breakpoint
CREATE TABLE "enrichment"."sheets" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"input_names" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "enrichment"."tool_calls" (
	"attempt_key" text PRIMARY KEY NOT NULL,
	"run_id" text NOT NULL,
	"tool" text NOT NULL,
	"status" text NOT NULL,
	"estimated_micros" bigint NOT NULL,
	"billed_micros" bigint,
	"estimated" boolean DEFAULT false NOT NULL,
	"tool_run_id" text,
	"result" jsonb,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "enrichment"."cells" ADD CONSTRAINT "cells_row_id_rows_id_fk" FOREIGN KEY ("row_id") REFERENCES "enrichment"."rows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enrichment"."cells" ADD CONSTRAINT "cells_column_id_columns_id_fk" FOREIGN KEY ("column_id") REFERENCES "enrichment"."columns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enrichment"."columns" ADD CONSTRAINT "columns_sheet_id_sheets_id_fk" FOREIGN KEY ("sheet_id") REFERENCES "enrichment"."sheets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enrichment"."rows" ADD CONSTRAINT "rows_sheet_id_sheets_id_fk" FOREIGN KEY ("sheet_id") REFERENCES "enrichment"."sheets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enrichment"."setup" ADD CONSTRAINT "setup_sheet_id_sheets_id_fk" FOREIGN KEY ("sheet_id") REFERENCES "enrichment"."sheets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cells_column_row" ON "enrichment"."cells" USING btree ("column_id","row_id");--> statement-breakpoint
CREATE UNIQUE INDEX "columns_sheet_name" ON "enrichment"."columns" USING btree ("sheet_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "columns_sheet_position" ON "enrichment"."columns" USING btree ("sheet_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "rows_sheet_position" ON "enrichment"."rows" USING btree ("sheet_id","position");--> statement-breakpoint
CREATE INDEX "tool_calls_created_at" ON "enrichment"."tool_calls" USING btree ("created_at");