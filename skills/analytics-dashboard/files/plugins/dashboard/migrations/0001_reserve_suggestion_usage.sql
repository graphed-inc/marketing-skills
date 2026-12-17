ALTER TABLE "dashboard"."tool_calls" ADD COLUMN "tool_run_id" text;--> statement-breakpoint
ALTER TABLE "dashboard"."tool_calls" ADD COLUMN "status" text DEFAULT 'completed' NOT NULL;