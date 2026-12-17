CREATE SCHEMA "seo-research";
--> statement-breakpoint
CREATE TABLE "seo-research"."daily_positions" (
	"tracked_id" integer NOT NULL,
	"day" date NOT NULL,
	"position" integer,
	"url" text,
	"depth" integer NOT NULL,
	"competitors" jsonb NOT NULL,
	CONSTRAINT "daily_positions_tracked_id_day_pk" PRIMARY KEY("tracked_id","day")
);
--> statement-breakpoint
CREATE TABLE "seo-research"."reports" (
	"run_id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"domain" text,
	"input" jsonb NOT NULL,
	"result" jsonb NOT NULL,
	"completed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "seo-research"."tool_cache" (
	"tool" text NOT NULL,
	"input_hash" text NOT NULL,
	"input" jsonb NOT NULL,
	"result" jsonb NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "tool_cache_tool_input_hash_pk" PRIMARY KEY("tool","input_hash")
);
--> statement-breakpoint
CREATE TABLE "seo-research"."tool_calls" (
	"tool_run_id" text PRIMARY KEY NOT NULL,
	"run_id" text NOT NULL,
	"tool" text NOT NULL,
	"billed_micros" bigint,
	"called_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "seo-research"."tracked_keywords" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "seo-research"."tracked_keywords_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"domain" text NOT NULL,
	"keyword" text NOT NULL,
	"location" integer NOT NULL,
	"language" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "seo-research"."daily_positions" ADD CONSTRAINT "daily_positions_tracked_id_tracked_keywords_id_fk" FOREIGN KEY ("tracked_id") REFERENCES "seo-research"."tracked_keywords"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "reports_kind_domain_completed" ON "seo-research"."reports" USING btree ("kind","domain","completed_at");--> statement-breakpoint
CREATE INDEX "tool_cache_expires" ON "seo-research"."tool_cache" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "tool_calls_called_at" ON "seo-research"."tool_calls" USING btree ("called_at");--> statement-breakpoint
CREATE INDEX "tool_calls_run_id" ON "seo-research"."tool_calls" USING btree ("run_id");--> statement-breakpoint
CREATE UNIQUE INDEX "tracked_market_keyword" ON "seo-research"."tracked_keywords" USING btree ("domain","location","language","keyword");