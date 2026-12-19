CREATE TABLE "ai-search"."overview_changes" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ai-search"."overview_changes_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"project_id" text NOT NULL,
	"run_id" text NOT NULL,
	"engine" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX "overview_changes_run" ON "ai-search"."overview_changes" USING btree ("project_id","run_id");
--> statement-breakpoint
-- Every write to a source row records what it changed, whichever version of
-- the plugin made it. The next read rebuilds only the summaries recorded here.
CREATE FUNCTION "ai-search".record_answer_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	IF TG_OP <> 'DELETE' THEN
		INSERT INTO "ai-search".overview_changes (project_id, run_id, engine)
		SELECT DISTINCT project_id, run_id, engine FROM new_rows;
	END IF;
	IF TG_OP <> 'INSERT' THEN
		INSERT INTO "ai-search".overview_changes (project_id, run_id, engine)
		SELECT DISTINCT project_id, run_id, engine FROM old_rows;
	END IF;
	RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER record_answer_change_insert AFTER INSERT ON "ai-search"."answers"
	REFERENCING NEW TABLE AS new_rows
	FOR EACH STATEMENT EXECUTE FUNCTION "ai-search".record_answer_change();
--> statement-breakpoint
CREATE TRIGGER record_answer_change_update AFTER UPDATE ON "ai-search"."answers"
	REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
	FOR EACH STATEMENT EXECUTE FUNCTION "ai-search".record_answer_change();
--> statement-breakpoint
CREATE TRIGGER record_answer_change_delete AFTER DELETE ON "ai-search"."answers"
	REFERENCING OLD TABLE AS old_rows
	FOR EACH STATEMENT EXECUTE FUNCTION "ai-search".record_answer_change();
--> statement-breakpoint
-- Summaries saved before this migration may already be out of date. Clear them
-- once, after the triggers exist, so no write falls in between.
UPDATE "ai-search"."projects" SET "overview_ready" = false;
