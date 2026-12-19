CREATE TABLE "seo-research"."keyword_count_changes" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "seo-research"."keyword_count_changes_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"domain" text NOT NULL,
	"location" text NOT NULL,
	"language" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX "keyword_count_changes_domain" ON "seo-research"."keyword_count_changes" USING btree ("domain");
--> statement-breakpoint
-- Every write to a source row records what it changed, whichever version of
-- the plugin made it. The next read rebuilds only the summaries recorded here.
CREATE FUNCTION "seo-research".record_report_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	IF coalesce(current_setting('seo_research.counts_saved', true), '') = 'on' THEN
		RETURN NULL;
	END IF;
	IF TG_OP <> 'DELETE' THEN
		INSERT INTO "seo-research".keyword_count_changes (domain, location, language)
		SELECT DISTINCT domain, input->>'location', input->>'language' FROM new_rows
		WHERE kind = 'site-overview' AND domain IS NOT NULL
			AND input->>'location' IS NOT NULL AND input->>'language' IS NOT NULL;
	END IF;
	IF TG_OP <> 'INSERT' THEN
		INSERT INTO "seo-research".keyword_count_changes (domain, location, language)
		SELECT DISTINCT domain, input->>'location', input->>'language' FROM old_rows
		WHERE kind = 'site-overview' AND domain IS NOT NULL
			AND input->>'location' IS NOT NULL AND input->>'language' IS NOT NULL;
	END IF;
	RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE FUNCTION "seo-research".record_cache_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	IF coalesce(current_setting('seo_research.counts_saved', true), '') = 'on' THEN
		RETURN NULL;
	END IF;
	IF TG_OP <> 'DELETE' THEN
		INSERT INTO "seo-research".keyword_count_changes (domain, location, language)
		SELECT DISTINCT input->>'target', input->>'locationCode', input->>'languageCode' FROM new_rows
		WHERE tool IN ('dataforseo:labs.domain_rank_overview.live', 'dataforseo:labs.ranked_keywords.live')
			AND expires_at > now() AND input->>'target' IS NOT NULL
			AND input->>'locationCode' IS NOT NULL AND input->>'languageCode' IS NOT NULL;
	END IF;
	IF TG_OP <> 'INSERT' THEN
		INSERT INTO "seo-research".keyword_count_changes (domain, location, language)
		SELECT DISTINCT input->>'target', input->>'locationCode', input->>'languageCode' FROM old_rows
		WHERE tool IN ('dataforseo:labs.domain_rank_overview.live', 'dataforseo:labs.ranked_keywords.live')
			AND expires_at > now() AND input->>'target' IS NOT NULL
			AND input->>'locationCode' IS NOT NULL AND input->>'languageCode' IS NOT NULL;
	END IF;
	RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER record_report_change_insert AFTER INSERT ON "seo-research"."reports"
	REFERENCING NEW TABLE AS new_rows
	FOR EACH STATEMENT EXECUTE FUNCTION "seo-research".record_report_change();
--> statement-breakpoint
CREATE TRIGGER record_report_change_update AFTER UPDATE ON "seo-research"."reports"
	REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
	FOR EACH STATEMENT EXECUTE FUNCTION "seo-research".record_report_change();
--> statement-breakpoint
CREATE TRIGGER record_report_change_delete AFTER DELETE ON "seo-research"."reports"
	REFERENCING OLD TABLE AS old_rows
	FOR EACH STATEMENT EXECUTE FUNCTION "seo-research".record_report_change();
--> statement-breakpoint
CREATE TRIGGER record_cache_change_insert AFTER INSERT ON "seo-research"."tool_cache"
	REFERENCING NEW TABLE AS new_rows
	FOR EACH STATEMENT EXECUTE FUNCTION "seo-research".record_cache_change();
--> statement-breakpoint
CREATE TRIGGER record_cache_change_update AFTER UPDATE ON "seo-research"."tool_cache"
	REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
	FOR EACH STATEMENT EXECUTE FUNCTION "seo-research".record_cache_change();
--> statement-breakpoint
CREATE TRIGGER record_cache_change_delete AFTER DELETE ON "seo-research"."tool_cache"
	REFERENCING OLD TABLE AS old_rows
	FOR EACH STATEMENT EXECUTE FUNCTION "seo-research".record_cache_change();
--> statement-breakpoint
-- Summaries saved before this migration may already be out of date. Clear them
-- once, after the triggers exist, so no write falls in between.
DELETE FROM "seo-research"."keyword_count_backfills";
--> statement-breakpoint
DELETE FROM "seo-research"."keyword_count_observations";
