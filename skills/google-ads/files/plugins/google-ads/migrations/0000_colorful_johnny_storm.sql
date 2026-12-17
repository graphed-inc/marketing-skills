CREATE SCHEMA "google-ads";
--> statement-breakpoint
CREATE TABLE "google-ads"."mutations" (
	"id" text PRIMARY KEY NOT NULL,
	"proposal_id" text NOT NULL,
	"account" text NOT NULL,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"request" jsonb NOT NULL,
	"response" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mutations_proposal_id_unique" UNIQUE("proposal_id")
);
--> statement-breakpoint
CREATE TABLE "google-ads"."proposals" (
	"id" text PRIMARY KEY NOT NULL,
	"review_id" text,
	"attempt" text NOT NULL,
	"account" text NOT NULL,
	"fingerprint" text NOT NULL,
	"kind" text NOT NULL,
	"change" jsonb NOT NULL,
	"reason" text NOT NULL,
	"evidence" jsonb NOT NULL,
	"status" text NOT NULL,
	"guard" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "google-ads"."reviews" (
	"id" text PRIMARY KEY NOT NULL,
	"attempt" text NOT NULL,
	"account" text NOT NULL,
	"start" text,
	"end" text,
	"scoreboard" jsonb,
	"terms" jsonb,
	"status" text NOT NULL,
	"summary" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reviews_attempt_unique" UNIQUE("attempt")
);
--> statement-breakpoint
CREATE TABLE "google-ads"."setup" (
	"id" text PRIMARY KEY NOT NULL,
	"step" text NOT NULL,
	"config" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "google-ads"."tool_calls" (
	"id" text PRIMARY KEY NOT NULL,
	"run_id" text NOT NULL,
	"tool" text NOT NULL,
	"fingerprint" text NOT NULL,
	"estimated_micros" bigint NOT NULL,
	"billed_micros" bigint,
	"estimated" boolean DEFAULT false NOT NULL,
	"status" text NOT NULL,
	"tool_run_id" text,
	"output" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "google-ads"."mutations" ADD CONSTRAINT "mutations_proposal_id_proposals_id_fk" FOREIGN KEY ("proposal_id") REFERENCES "google-ads"."proposals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "google-ads"."proposals" ADD CONSTRAINT "proposals_review_id_reviews_id_fk" FOREIGN KEY ("review_id") REFERENCES "google-ads"."reviews"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mutations_account_date" ON "google-ads"."mutations" USING btree ("account","created_at");--> statement-breakpoint
CREATE INDEX "proposals_account_status_date" ON "google-ads"."proposals" USING btree ("account","status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "proposals_attempt_fingerprint" ON "google-ads"."proposals" USING btree ("attempt","fingerprint");--> statement-breakpoint
CREATE INDEX "reviews_account_date" ON "google-ads"."reviews" USING btree ("account","created_at");--> statement-breakpoint
CREATE INDEX "tool_calls_date" ON "google-ads"."tool_calls" USING btree ("created_at");