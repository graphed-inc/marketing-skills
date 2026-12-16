import { parseArgs } from "node:util";
import { sql } from "kysely";
import { destroyDb, getDb } from "@app/core";
import { teamAccessMode } from "@app/core/db/index";
import { Graphed } from "@graphed-inc/sdk";
import { createAccountRequest, processAccountRequest } from "@app/core/tam/account-requests";
import { createApiKey, parseScopes } from "@app/core/tam/apikeys";
import { integrationDemand, readShipped, writeShipped } from "@app/core/tam/integration-gaps";
import { SLUG_PATTERN, shipIntegration, unshipIntegration } from "@app/core/tam/integrations";
import { runSubdomains } from "./admin-subdomains";
import { runPruneJobs } from "./admin-prune";

// Admin housekeeping.
//   keys create --name "ae-team" --by <name> [--scopes contacts,customers] [--expires-days 90]   (prints the key ONCE)
//                                               no scopes = company data only; contacts = people + web events, customers = customer rows
//   keys list | keys revoke --id N
//   limits show | limits set --daily 1 --monthly 10 --by <name>
//   paid enable|disable --by <name>             (global kill switch for paid enrichment)
//   review [--import N]                         open review-queue rows
//   requests                                    open refresh requests from the team
//   request run --account N --text "..." --by <name>   one self-serve account request (same path as the account page)
//   subdomains --dry-run|--apply|--undo         subdomain roll-up (aliases / hosted stores), see core/tam/subdomains.ts
//   prune-jobs --dry-run|--apply                delete provably-empty enrichment job bookkeeping
//   integrations list|ship --slug x --date YYYY-MM-DD [--note "..."]|unship --slug x   shipped-integration registry (core/tam/integrations.ts)
//   stats                                       table counts + access mode
const [area, action, ...rest] = process.argv.slice(2);
const ownFlags = area === "subdomains" || area === "prune-jobs"; // these parse their own --flags (argv after the area)
const { values } = parseArgs({ args: ownFlags ? [] : rest, options: { account: { type: "string" }, text: { type: "string" }, name: { type: "string" }, by: { type: "string" }, id: { type: "string" }, daily: { type: "string" }, monthly: { type: "string" }, import: { type: "string" }, slug: { type: "string" }, date: { type: "string" }, note: { type: "string" }, scopes: { type: "string" }, "expires-days": { type: "string" } } });
const out = (x: unknown) => console.log(JSON.stringify(x, null, 2));

async function main(): Promise<void> {
  const db = getDb();
  if (area === "subdomains") {
    await runSubdomains(db, process.argv.slice(3));
  } else if (area === "prune-jobs") {
    await runPruneJobs(db, process.argv.slice(3));
  } else if (area === "keys" && action === "create") {
    if (!values.name || !values.by) throw new Error("--name and --by are required");
    const days = values["expires-days"] === undefined ? null : Number(values["expires-days"]);
    if (days !== null && !(Number.isInteger(days) && days > 0 && days <= 3650)) throw new Error("--expires-days must be a whole number of days, 1-3650");
    const k = await createApiKey(db, values.name, values.by, { scopes: parseScopes(values.scopes), expiresAt: days ? new Date(Date.now() + days * 86_400_000) : null });
    out({ ...k, note: "Shown once. Store it in the teammate's agent env as TAM_API_KEY; never commit it." });
  } else if (area === "keys" && action === "list") {
    out(await db.selectFrom("api_keys").select(["id", "name", "role", "scopes", "key_prefix", "created_by", "created_at", "expires_at", "last_used_at", "revoked_at"]).orderBy("id").execute());
  } else if (area === "keys" && action === "revoke") {
    await db.updateTable("api_keys").set({ revoked_at: new Date() }).where("id", "=", values.id!).execute();
    out({ revoked: values.id });
  } else if (area === "limits" && action === "set") {
    for (const [scope, v] of [["daily", values.daily], ["monthly", values.monthly]] as const) {
      if (v === undefined) continue;
      await db.insertInto("spend_limits").values({ scope, cap_usd: Number(v), set_by: values.by ?? "admin" }).onConflict((oc) => oc.column("scope").doUpdateSet({ cap_usd: Number(v), set_by: values.by ?? "admin", set_at: new Date() })).execute();
    }
    out(await db.selectFrom("spend_limits").selectAll().execute());
  } else if (area === "limits") {
    out(await db.selectFrom("spend_limits").selectAll().execute());
  } else if (area === "paid" && (action === "enable" || action === "disable")) {
    await db.updateTable("app_settings").set({ value: JSON.stringify(action === "enable"), updated_at: new Date() }).where("key", "=", "paid_enrichment_enabled").execute();
    out({ paid_enrichment_enabled: action === "enable", by: values.by ?? "admin" });
  } else if (area === "review") {
    let q = db.selectFrom("source_rows").select(["id", "import_id", "row_number", "domain_raw", "reason", "review_note", "raw"]).where("result", "=", "review").where("review_status", "=", "open");
    if (values.import) q = q.where("import_id", "=", values.import);
    out(await q.orderBy("id").limit(200).execute());
  } else if (area === "request" && action === "run") {
    if (!values.account || !values.text || !values.by) throw new Error("--account, --text and --by are required");
    const id = await createAccountRequest(db, values.account, values.text, values.by);
    await processAccountRequest(db, new Graphed(), id);
    out(await db.selectFrom("refresh_requests").selectAll().where("id", "=", id).executeTakeFirstOrThrow());
  } else if (area === "requests") {
    out(await db.selectFrom("refresh_requests").selectAll().where("status", "=", "open").orderBy("id").execute());
  } else if (area === "integrations") {
    const list = await readShipped(db);
    if (action === "ship") {
      if (!values.slug || !SLUG_PATTERN.test(values.slug)) throw new Error("--slug is required (lowercase letters, digits, underscores; see core/tam/integrations.ts)");
      if (!values.date || !/^\d{4}-\d{2}-\d{2}$/.test(values.date) || Number.isNaN(Date.parse(values.date))) throw new Error("--date YYYY-MM-DD is required");
      await writeShipped(db, shipIntegration(list, { slug: values.slug, shipped_at: values.date, note: values.note ?? "" }));
    } else if (action === "unship") {
      if (!values.slug) throw new Error("--slug is required");
      await writeShipped(db, unshipIntegration(list, values.slug));
    } else if (action !== "list") {
      throw new Error("integrations list | ship --slug x --date YYYY-MM-DD | unship --slug x");
    }
    const shipped = await readShipped(db);
    const demand = await integrationDemand(db);
    out({ shipped: shipped.map((e) => ({ ...e, accounts_that_asked: demand.find((d) => d.slug === e.slug)?.asked ?? 0 })), top_demand: demand.slice(0, 15) });
  } else if (area === "stats") {
    const counts = await sql<{ t: string; n: number }>`
      select 'accounts' t, count(*)::int n from accounts union all select 'observations', count(*)::int from observations
      union all select 'source_rows', count(*)::int from source_rows union all select 'review_open', count(*)::int from source_rows where result='review' and review_status='open'
      union all select 'segments', count(*)::int from segments union all select 'provider_runs', count(*)::int from provider_runs`.execute(db);
    const settings = await db.selectFrom("app_settings").selectAll().execute();
    out({ counts: counts.rows, settings, teamAccessMode: teamAccessMode() });
  } else {
    console.log("areas: keys create|list|revoke, limits show|set, paid enable|disable, review, requests, request run, integrations list|ship|unship, stats, subdomains, prune-jobs");
  }
  await destroyDb();
}

main().catch(async (e) => {
  console.error(e);
  await destroyDb();
  process.exit(1);
});
