CREATE TABLE "dashboard"."board_snapshots" (
	"board_key" text NOT NULL,
	"fingerprint" text NOT NULL,
	"window_start" text NOT NULL,
	"window_end" text NOT NULL,
	"data" jsonb NOT NULL,
	"as_of" timestamp with time zone NOT NULL,
	"board_id" text,
	CONSTRAINT "board_snapshots_board_key_fingerprint_window_start_window_end_pk" PRIMARY KEY("board_key","fingerprint","window_start","window_end")
);
--> statement-breakpoint
CREATE TABLE "dashboard"."source_catalog" (
	"key" text PRIMARY KEY NOT NULL,
	"sources" jsonb,
	"estimate" jsonb,
	"as_of" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dashboard"."source_columns" (
	"source_schema" text NOT NULL,
	"source_table" text NOT NULL,
	"columns" jsonb NOT NULL,
	"as_of" timestamp with time zone NOT NULL,
	CONSTRAINT "source_columns_source_schema_source_table_pk" PRIMARY KEY("source_schema","source_table")
);
--> statement-breakpoint
ALTER TABLE "dashboard"."board_snapshots" ADD CONSTRAINT "board_snapshots_board_id_boards_id_fk" FOREIGN KEY ("board_id") REFERENCES "dashboard"."boards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "board_snapshots_recent_idx" ON "dashboard"."board_snapshots" USING btree ("board_key","as_of" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "board_snapshots_board_id_idx" ON "dashboard"."board_snapshots" USING btree ("board_id");