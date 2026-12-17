CREATE TABLE "dashboard"."warehouse_sync_events" (
	"source_id" text NOT NULL,
	"synced_at" timestamp with time zone NOT NULL,
	CONSTRAINT "warehouse_sync_events_source_id_synced_at_pk" PRIMARY KEY("source_id","synced_at")
);
