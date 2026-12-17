CREATE TABLE "seo-research"."keyword_count_backfills" (
	"domain" text NOT NULL,
	"location" integer NOT NULL,
	"language" text NOT NULL,
	CONSTRAINT "keyword_count_backfills_domain_location_language_pk" PRIMARY KEY("domain","location","language")
);
--> statement-breakpoint
CREATE TABLE "seo-research"."keyword_count_observations" (
	"domain" text NOT NULL,
	"location" integer NOT NULL,
	"language" text NOT NULL,
	"source" text NOT NULL,
	"filters" jsonb NOT NULL,
	"input_hash" text NOT NULL,
	"count" double precision,
	"recency" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone,
	CONSTRAINT "keyword_count_observations_domain_location_language_source_filters_input_hash_pk" PRIMARY KEY("domain","location","language","source","filters","input_hash")
);
--> statement-breakpoint
CREATE INDEX "keyword_count_latest" ON "seo-research"."keyword_count_observations" USING btree ("domain","location","language","source","filters","recency" DESC NULLS LAST) WHERE "seo-research"."keyword_count_observations"."count" IS NOT NULL;