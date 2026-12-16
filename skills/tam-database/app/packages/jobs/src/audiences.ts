import { parseArgs } from "node:util";
import { destroyDb, getDb } from "@app/core";
import { AUDIENCE_SYNCS, ensureSyncs, refreshPrimerStatus, syncAudience } from "@app/core/tam/ad-audience-sync";

// Ad audiences → Primer, once a day (optional, needs PRIMER_API_KEY). See core/tam/ad-audience-sync.ts and README "Primer sync".
//   npm run audiences                       push every enabled sync, then read Primer status (the audiences-daily job)
//   npm run audiences -- --dry-run          compute today's list and the diff; send nothing, change nothing
//   npm run audiences -- --only status      just refresh the Primer status snapshot
//   npm run audiences -- --slug ads-new-stores-2m --force    push even past the "over half the list left" guard
//   npm run audiences -- --audience-id <id> --slug …         pin the Primer audience instead of finding it by name
//   npm run audiences -- --disable --slug …   /  --enable --slug …
const { values } = parseArgs({ options: {
  slug: { type: "string" }, only: { type: "string" }, "dry-run": { type: "boolean", default: false }, force: { type: "boolean", default: false },
  "audience-id": { type: "string" }, enable: { type: "boolean", default: false }, disable: { type: "boolean", default: false },
} });
const db = getDb();
const log = (m: string) => console.log(`${new Date().toISOString()} ${m}`);
let failed = false;
try {
  await ensureSyncs(db);
  if (values.enable || values.disable || values["audience-id"]) {
    if (!values.slug) throw new Error("--slug is required with --enable/--disable/--audience-id");
    await db.updateTable("ad_audience_syncs").set({
      ...(values.enable || values.disable ? { enabled: values.enable } : {}),
      ...(values["audience-id"] ? { primer_audience_id: values["audience-id"] } : {}),
      updated_at: new Date(),
    }).where("slug", "=", values.slug).execute();
    log(`updated ${values.slug}`);
  }
  const syncs = await db.selectFrom("ad_audience_syncs").selectAll()
    .$if(!!values.slug, (q) => q.where("slug", "=", values.slug!))
    .$if(!values.slug, (q) => q.where("enabled", "=", true))
    .execute();
  if (!syncs.length) log(`no enabled syncs (known: ${AUDIENCE_SYNCS.map((s) => s.slug).join(", ")})`);
  for (const s of syncs) {
    if (values.only !== "status") {
      const r = await syncAudience(db, s.slug, { dryRun: values["dry-run"], force: values.force, log });
      console.log(JSON.stringify(r, null, 2));
      if (r.status === "error" || r.status === "refused") failed = true;
    }
    if (!values["dry-run"]) await refreshPrimerStatus(db, s.slug, log);
  }
} finally {
  await destroyDb();
}
if (failed) process.exitCode = 1;
