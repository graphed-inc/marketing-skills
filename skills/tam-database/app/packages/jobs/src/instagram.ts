import { parseArgs } from "node:util";
import { sql } from "kysely";
import { Graphed } from "@graphed-inc/sdk";
import { destroyDb, getDb } from "@app/core";
import { approveJob, planEnrichment, runJob, settleBilling, writeObservations } from "@app/core/tam/enrichment";
import { extractSocialLinks, fetchHomepage } from "@app/core/tam/social";
import type { ParsedObservation } from "@app/core/tam/adapters";

// Instagram follower backfill (optional, ScrapeCreators via Graphed Tools). Cohorts:
//   top    ecom ≥ the 75th-percentile revenue (the original backfill, $75 cap)
//   young  ecom stores under 3 years old (for the "huge following, small sales estimate" play; $25 cap)
//   new    stores the Store Leads feed added in the last 30 days (daily in prospects-daily; $5 a MONTH)
//
//   npm run instagram -- [--cohort top|young|new] --phase scan|followers|all [--cap 75] [--concurrency 24] [--follower-concurrency 8]
//   (a second `--phase followers` runner can run alongside: in-flight lookups are skipped, the cap is shared)
//   npm run instagram -- --status
//
//   scan       free: each account's own homepage, footer-first Instagram (+ LinkedIn) link.
//              Resumable: the cursor lives in app_settings.instagram_backfill.
//   followers  paid (ScrapeCreators profile, ~$0.0022): accounts with a link and no follower
//              count, in planned + approved chunks of 500 under one overall cap. Stops on the
//              first budget refusal (kill switch, cap, daily/monthly limit).
const { values } = parseArgs({
  options: { cohort: { type: "string", default: "top" }, phase: { type: "string", default: "all" }, cap: { type: "string" }, concurrency: { type: "string", default: "24" }, status: { type: "boolean", default: false }, "follower-concurrency": { type: "string", default: "8" } },
});

const APPROVAL =
  "Standing approval: Instagram follower counts (shown rounded to the nearest thousand) for the top 25% of e-commerce accounts by revenue, under the cohort cap.";
const AUDIENCE_APPROVAL =
  "Standing approval: Instagram follower counts for e-commerce stores under 3 years old plus every new store the daily feed adds, for the huge-following / small-sales-estimate play, under the cohort cap.";

type Cohort = { label: string; by: string; stateKey: string; approval: string; cap: number; monthly: boolean; where: (s: State) => ReturnType<typeof sql> };
const COHORTS: Record<string, Cohort> = {
  top: { label: "top 25% of e-commerce by revenue", by: "instagram-backfill", stateKey: "instagram_backfill", approval: APPROVAL, cap: 75, monthly: false,
    where: (s) => sql`tam_segment = 'ecommerce' and revenue_annual_usd >= ${s.cutoffUsd} and not hosted_store` },
  young: { label: "e-commerce stores under 3 years old", by: "instagram-young", stateKey: "instagram_backfill_young", approval: AUDIENCE_APPROVAL, cap: 25, monthly: false,
    where: () => sql`tam_segment = 'ecommerce' and store_created_date > current_date - 1096 and not hosted_store and tam_status = 'active'` },
  new: { label: "stores the Store Leads feed added in the last 30 days", by: "instagram-new-stores", stateKey: "instagram_backfill_new", approval: AUDIENCE_APPROVAL, cap: 5, monthly: true,
    where: () => sql`tam_source = 'Store Leads new store' and created_at > now() - interval '30 days' and not hosted_store and tam_status = 'active'` },
};
const C = COHORTS[values.cohort ?? "top"];
if (!C) throw new Error(`--cohort must be one of ${Object.keys(COHORTS).join(", ")}`);
const BY = C.by;
const STATE_KEY = C.stateKey;
const CHUNK = 500;

type State = { cutoffUsd: number; cursor: string; scanned: number; foundInstagram: number; foundLinkedin: number; botWall: number; unreachable: number; noLinks: number; scanDone: boolean; followerJobs: string[]; updatedAt: string };

const db = getDb();
const log = (m: string) => console.log(`${new Date().toISOString()} ${m}`);

async function loadState(): Promise<State> {
  const row = await db.selectFrom("app_settings").select("value").where("key", "=", STATE_KEY).executeTakeFirst();
  if (row) return row.value as State;
  const { cutoff } = await sql<{ cutoff: string }>`select percentile_disc(0.75) within group (order by revenue_annual_usd) as cutoff from accounts where tam_segment = 'ecommerce'`.execute(db).then((r) => r.rows[0]);
  return { cutoffUsd: Number(cutoff), cursor: "0", scanned: 0, foundInstagram: 0, foundLinkedin: 0, botWall: 0, unreachable: 0, noLinks: 0, scanDone: false, followerJobs: [], updatedAt: new Date().toISOString() };
}

async function saveState(s: State): Promise<void> {
  s.updatedAt = new Date().toISOString();
  await db.insertInto("app_settings").values({ key: STATE_KEY, value: JSON.stringify(s) }).onConflict((oc) => oc.column("key").doUpdateSet({ value: JSON.stringify(s), updated_at: new Date() })).execute();
}

const cohort = (s: State) => C.where(s);

async function scan(s: State, concurrency: number): Promise<void> {
  for (;;) {
    const batch = await db
      .selectFrom("accounts")
      .select(["id", "domain", "name"])
      .where(cohort(s) as never)
      .where("instagram_url", "is", null)
      .where("id", ">", s.cursor)
      .orderBy("id")
      .limit(concurrency * 20)
      .execute();
    if (!batch.length) break;
    let i = 0;
    const worker = async () => {
      while (i < batch.length) {
        const a = batch[i++];
        const page = await fetchHomepage(a.domain);
        s.scanned++;
        if (!page.ok) { if (page.reason === "bot_wall") s.botWall++; else s.unreachable++; continue; }
        const links = extractSocialLinks(page.html, [a.domain, a.name ?? ""]);
        const obs: ParsedObservation[] = [];
        const method = (foot: boolean) => `own homepage scan of https://${a.domain}${foot ? " (footer link)" : ""}`;
        if (links.instagram) { obs.push({ field: "instagram_url", value: links.instagram.url, confidence: "likely", method: method(links.instagram.inFooter) }); s.foundInstagram++; }
        if (links.linkedin) { obs.push({ field: "linkedin_url", value: links.linkedin.url, confidence: "likely", method: method(links.linkedin.inFooter) }); s.foundLinkedin++; }
        if (!obs.length) { s.noLinks++; continue; }
        await writeObservations(db, null, a.id, "homepage_scan", { observations: obs });
      }
    };
    await Promise.all(Array.from({ length: concurrency }, worker));
    s.cursor = batch[batch.length - 1].id;
    await saveState(s);
    log(`scan: ${s.scanned} scanned · instagram ${s.foundInstagram} · linkedin ${s.foundLinkedin} · bot wall ${s.botWall} · unreachable ${s.unreachable} · no links ${s.noLinks}`);
  }
  s.scanDone = true;
  await saveState(s);
}

async function committedUsd(): Promise<number> {
  const r = await sql<{ c: string }>`select coalesce(sum(case when r.billing_settled then coalesce(r.billed_usd, 0) else r.max_usd end), 0) as c
    from provider_runs r join enrichment_jobs j on j.id = r.first_job_id where j.created_by = ${BY}
      ${C.monthly ? sql`and r.created_at >= date_trunc('month', now())` : sql``}`.execute(db);
  return Number(r.rows[0].c);
}

async function followers(s: State, capUsd: number, graphed: Graphed, followerConcurrency: number): Promise<void> {
  for (;;) {
    const spent = await committedUsd();
    const rows = await db
      .selectFrom("accounts")
      .select("id")
      .where(cohort(s) as never)
      .where("instagram_url", "is not", null)
      .where("instagram_followers", "is", null)
      // skip lookups already done, in flight (a parallel runner), or failed twice — so runners never collide or loop
      .where(sql<boolean>`not exists (select 1 from provider_runs r where r.account_id = accounts.id and r.adapter = 'instagram_profile' and r.created_at > now() - interval '180 days'
        and (r.status in ('parsed', 'ready', 'reserved', 'started') or (r.status = 'failed' and r.attempts >= 2)))`)
      .orderBy("revenue_annual_usd", "desc")
      .limit(CHUNK)
      .execute();
    if (!rows.length) { log("followers: no accounts left to look up"); return; }
    const remaining = Math.round((capUsd - spent) * 10000) / 10000;
    if (remaining < 0.0022) { log(`followers: ${C.monthly ? "monthly" : "overall"} cap $${capUsd} reached (committed $${spent.toFixed(4)})`); return; }
    const plan = await planEnrichment(db, { accountIds: rows.map((r) => r.id), groups: ["social"], createdBy: BY, stage: "batch" });
    if (plan.fetchCalls === 0) { log("followers: nothing to buy in this chunk"); return; }
    await approveJob(db, plan.jobId, { capUsd: Math.min(plan.maxUsd, remaining), by: "admin", approvalText: `${C.approval} ${C.monthly ? "Monthly" : "Overall"} cap $${capUsd}; chunk of ${rows.length}.` });
    s.followerJobs.push(plan.jobId);
    await saveState(s);
    const report = await runJob(db, graphed.tools, plan.jobId, { concurrency: followerConcurrency, waitSeconds: 120 });
    log(`followers: job ${plan.jobId} — ${report.items.freshCalls} lookups, ${report.accounts.enriched} with a count, $${(report.usd.actualSettled + report.usd.pendingBillingWorstCase).toFixed(4)}; backfill total $${(await committedUsd()).toFixed(4)}`);
    if (report.stopReason) { log(`followers: STOP — ${report.stopReason}`); return; }
    // Belt and braces against a re-plan loop: a chunk that made no call and found nothing will not do better next time.
    if (report.items.freshCalls === 0 && report.accounts.enriched === 0) { log("followers: chunk made no lookups — stopping"); return; }
  }
}

async function status(s: State): Promise<void> {
  const r = await sql<Record<string, number>>`select count(*)::int as cohort, count(instagram_url)::int as with_link, count(instagram_followers)::int as with_followers
    from accounts where ${cohort(s)}`.execute(db);
  console.log(JSON.stringify({ state: s, ...r.rows[0], spentUsd: await committedUsd() }, null, 2));
}

async function main(): Promise<void> {
  const s = await loadState();
  if (values.status) return status(s);
  log(`cohort: ${C.label}${values.cohort === "top" || !values.cohort ? ` (≥ $${Math.round(s.cutoffUsd).toLocaleString()})` : ""}`);
  if (values.phase === "scan" || values.phase === "all") await scan(s, Number(values.concurrency));
  if (values.phase === "followers" || values.phase === "all") {
    const graphed = new Graphed();
    await followers(s, Math.min(Number(values.cap ?? C.cap), C.cap), graphed, Number(values["follower-concurrency"]));
    await settleBilling(db, graphed.tools);
  }
  await status(s);
}

main()
  .then(() => destroyDb())
  .catch(async (e) => {
    console.error(e);
    await destroyDb();
    process.exit(1);
  });
