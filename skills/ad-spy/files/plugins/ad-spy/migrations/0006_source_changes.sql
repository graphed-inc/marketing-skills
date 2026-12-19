CREATE TABLE "ad-spy"."competitor_changes" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ad-spy"."competitor_changes_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"competitor" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ad-spy"."research_changes" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ad-spy"."research_changes_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"run_id" text NOT NULL,
	"persona" integer,
	"need" integer
);
--> statement-breakpoint
CREATE INDEX "competitor_changes_competitor" ON "ad-spy"."competitor_changes" USING btree ("competitor");--> statement-breakpoint
CREATE INDEX "research_changes_run" ON "ad-spy"."research_changes" USING btree ("run_id");
--> statement-breakpoint
-- Every write to a source row records what it changed, whichever version of
-- the plugin made it. The next read rebuilds only the summaries recorded here.
CREATE FUNCTION "ad-spy".record_concept_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	IF TG_OP <> 'DELETE' THEN
		INSERT INTO "ad-spy".research_changes (run_id, persona, need)
		SELECT DISTINCT research_run_id, persona, need FROM new_rows;
	END IF;
	IF TG_OP <> 'INSERT' THEN
		INSERT INTO "ad-spy".research_changes (run_id, persona, need)
		SELECT DISTINCT research_run_id, persona, need FROM old_rows;
	END IF;
	RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE FUNCTION "ad-spy".record_research_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	INSERT INTO "ad-spy".research_changes (run_id) SELECT run_id FROM new_rows;
	RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE FUNCTION "ad-spy".record_ad_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	IF TG_OP = 'INSERT' THEN
		INSERT INTO "ad-spy".competitor_changes (competitor) SELECT DISTINCT competitor FROM new_rows;
	ELSIF TG_OP = 'DELETE' THEN
		INSERT INTO "ad-spy".competitor_changes (competitor) SELECT DISTINCT competitor FROM old_rows;
	ELSE
		-- Most pulls only move last_seen_at, which no summary uses.
		INSERT INTO "ad-spy".competitor_changes (competitor)
		SELECT DISTINCT unnest(ARRAY[before.competitor, after.competitor])
		FROM old_rows AS before JOIN new_rows AS after USING (id)
		WHERE (before.competitor, before.platform, before.active, before.first_seen_at, before.hook, before.angle)
			IS DISTINCT FROM (after.competitor, after.platform, after.active, after.first_seen_at, after.hook, after.angle);
	END IF;
	RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER record_concept_change_insert AFTER INSERT ON "ad-spy"."concepts"
	REFERENCING NEW TABLE AS new_rows
	FOR EACH STATEMENT EXECUTE FUNCTION "ad-spy".record_concept_change();
--> statement-breakpoint
CREATE TRIGGER record_concept_change_update AFTER UPDATE ON "ad-spy"."concepts"
	REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
	FOR EACH STATEMENT EXECUTE FUNCTION "ad-spy".record_concept_change();
--> statement-breakpoint
CREATE TRIGGER record_concept_change_delete AFTER DELETE ON "ad-spy"."concepts"
	REFERENCING OLD TABLE AS old_rows
	FOR EACH STATEMENT EXECUTE FUNCTION "ad-spy".record_concept_change();
--> statement-breakpoint
CREATE TRIGGER record_research_change_update AFTER UPDATE ON "ad-spy"."research"
	REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
	FOR EACH STATEMENT EXECUTE FUNCTION "ad-spy".record_research_change();
--> statement-breakpoint
CREATE TRIGGER record_ad_change_insert AFTER INSERT ON "ad-spy"."ads"
	REFERENCING NEW TABLE AS new_rows
	FOR EACH STATEMENT EXECUTE FUNCTION "ad-spy".record_ad_change();
--> statement-breakpoint
CREATE TRIGGER record_ad_change_update AFTER UPDATE ON "ad-spy"."ads"
	REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
	FOR EACH STATEMENT EXECUTE FUNCTION "ad-spy".record_ad_change();
--> statement-breakpoint
CREATE TRIGGER record_ad_change_delete AFTER DELETE ON "ad-spy"."ads"
	REFERENCING OLD TABLE AS old_rows
	FOR EACH STATEMENT EXECUTE FUNCTION "ad-spy".record_ad_change();
--> statement-breakpoint
-- Summaries saved before this migration may already be out of date. Clear them
-- once, after the triggers exist, so no write falls in between.
DELETE FROM "ad-spy"."research_cell_projections";
--> statement-breakpoint
DELETE FROM "ad-spy"."research_projections";
--> statement-breakpoint
DELETE FROM "ad-spy"."competitor_summaries";
