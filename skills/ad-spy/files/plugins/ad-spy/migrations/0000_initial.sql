CREATE SCHEMA "ad-spy";
--> statement-breakpoint
CREATE TYPE "ad-spy"."creative_style" AS ENUM('ugc talking head', 'founder to camera', 'testimonial', 'product demo', 'screen recording', 'motion graphics', 'animation', 'static product', 'lifestyle photo', 'meme', 'text graphic', 'comparison', 'before after', 'podcast clip', 'carousel', 'other');--> statement-breakpoint
CREATE TYPE "ad-spy"."hook_type" AS ENUM('question', 'bold claim', 'problem callout', 'statistic', 'testimonial', 'demo', 'curiosity', 'offer', 'pattern interrupt', 'social proof', 'other');--> statement-breakpoint
CREATE TABLE "ad-spy"."ads" (
	"id" text PRIMARY KEY NOT NULL,
	"competitor" text NOT NULL,
	"platform" text NOT NULL,
	"external_id" text NOT NULL,
	"advertiser" text NOT NULL,
	"library_url" text,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"active" boolean NOT NULL,
	"copy" text,
	"headline" text,
	"cta" text,
	"landing_url" text,
	"media_type" text NOT NULL,
	"media" jsonb NOT NULL,
	"impressions" jsonb,
	"transcript" text,
	"raw" jsonb NOT NULL,
	"tagged_at" timestamp with time zone,
	"hook" text,
	"hook_type" "ad-spy"."hook_type",
	"angle" text,
	"offer" text,
	"creative_style" "ad-spy"."creative_style",
	"audience" text,
	"emotions" text[],
	"pain_points" text[],
	"benefits" text[],
	"tags" text[]
);
--> statement-breakpoint
CREATE TABLE "ad-spy"."concepts" (
	"run_id" text PRIMARY KEY NOT NULL,
	"research_run_id" text NOT NULL,
	"persona" integer NOT NULL,
	"need" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"content" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ad-spy"."research" (
	"run_id" text PRIMARY KEY NOT NULL,
	"brand_domain" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"snapshot" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ad-spy"."runs" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"attempt" text,
	"scheduled_day" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"result" jsonb,
	"error" text
);
--> statement-breakpoint
CREATE TABLE "ad-spy"."setup" (
	"id" text PRIMARY KEY NOT NULL,
	"revision" integer NOT NULL,
	"state" jsonb NOT NULL,
	"config" jsonb,
	"run_id" text
);
--> statement-breakpoint
CREATE TABLE "ad-spy"."tool_cache" (
	"tool" text NOT NULL,
	"input_hash" text NOT NULL,
	"input" jsonb NOT NULL,
	"result" jsonb NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "tool_cache_tool_input_hash_pk" PRIMARY KEY("tool","input_hash")
);
--> statement-breakpoint
CREATE TABLE "ad-spy"."tool_calls" (
	"id" text PRIMARY KEY NOT NULL,
	"run_id" text NOT NULL,
	"tool" text NOT NULL,
	"tool_run_id" text,
	"billed_micros" bigint,
	"estimated_micros" bigint NOT NULL,
	"status" text NOT NULL,
	"called_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ad-spy"."concepts" ADD CONSTRAINT "concepts_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "ad-spy"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad-spy"."concepts" ADD CONSTRAINT "concepts_research_run_id_research_run_id_fk" FOREIGN KEY ("research_run_id") REFERENCES "ad-spy"."research"("run_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad-spy"."research" ADD CONSTRAINT "research_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "ad-spy"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad-spy"."tool_calls" ADD CONSTRAINT "tool_calls_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "ad-spy"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ads_source" ON "ad-spy"."ads" USING btree ("competitor","platform","external_id");--> statement-breakpoint
CREATE INDEX "ads_first_seen" ON "ad-spy"."ads" USING btree ("first_seen_at");--> statement-breakpoint
CREATE INDEX "ads_filters" ON "ad-spy"."ads" USING btree ("platform","active","hook_type");--> statement-breakpoint
CREATE INDEX "concepts_cell" ON "ad-spy"."concepts" USING btree ("research_run_id","persona","need");--> statement-breakpoint
CREATE INDEX "research_brand_created" ON "ad-spy"."research" USING btree ("brand_domain","created_at");--> statement-breakpoint
CREATE INDEX "runs_started" ON "ad-spy"."runs" USING btree ("started_at");--> statement-breakpoint
CREATE UNIQUE INDEX "runs_attempt" ON "ad-spy"."runs" USING btree ("attempt");--> statement-breakpoint
CREATE UNIQUE INDEX "runs_scheduled_day" ON "ad-spy"."runs" USING btree ("scheduled_day");--> statement-breakpoint
CREATE INDEX "tool_cache_expires" ON "ad-spy"."tool_cache" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "tool_calls_called" ON "ad-spy"."tool_calls" USING btree ("called_at");--> statement-breakpoint
CREATE INDEX "tool_calls_run" ON "ad-spy"."tool_calls" USING btree ("run_id");--> statement-breakpoint
CREATE UNIQUE INDEX "tool_calls_provider_run" ON "ad-spy"."tool_calls" USING btree ("tool_run_id");