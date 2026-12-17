CREATE SCHEMA "dashboard";
--> statement-breakpoint
CREATE TABLE "dashboard"."boards" (
	"id" text PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"source_schema" text NOT NULL,
	"source_table" text NOT NULL,
	"date_column" text NOT NULL,
	"measure" jsonb NOT NULL,
	"group_by" text,
	"filters" jsonb NOT NULL,
	"default_range" integer NOT NULL,
	"position" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dashboard"."setup" (
	"id" text PRIMARY KEY NOT NULL,
	"state" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dashboard"."tool_calls" (
	"run_id" text PRIMARY KEY NOT NULL,
	"attempt" text NOT NULL,
	"model" text NOT NULL,
	"billed_micros" bigint NOT NULL,
	"estimated" boolean NOT NULL,
	"called_at" timestamp with time zone DEFAULT now() NOT NULL
);
