#!/usr/bin/env node
// Render the Google Ads core-campaign digest for a chat channel.
//
// Same bridge as bin/pause-report.js: the cloud job (jobs.gads-core-daily)
// records alerts + negative proposals; this tool signs into the private app with
// a Graphed session cookie, reads the run, and prints markdown. A runner of your
// choice (e.g. a headless Claude whose only tool sends a chat message) posts it.
// No chat credentials anywhere in this project.
//
// Usage:
//   node bin/gcore-report.js                # latest run → daily message (stdout)
//   node bin/gcore-report.js --run-id 7     # a specific run
//   node bin/gcore-report.js --weekly       # that run's weekly recommendations message
//   node bin/gcore-report.js --json         # raw JSON (runner preflight)
//   node bin/gcore-report.js --trigger      # run the cloud job now (manual), then report
//
// Exit codes: 0 ok · 3 app unreachable / not signed in · 5 no weekly section on this run

const { execFileSync } = require("child_process");
const path = require("path");
const os = require("os");

const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const val = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : null; };

function service() {
  const json = execFileSync("graphed", ["services", "list", "--format", "json"], { encoding: "utf8", cwd: path.join(__dirname, "..") });
  const svc = JSON.parse(json).services.find((s) => s.name === "web");
  if (!svc || !svc.launch_url) throw new Error("could not resolve the web service from `graphed services list`");
  return svc;
}
function newSession(launchUrl) {
  const jar = require("./_app").cookieJar("gcorereport");
  execFileSync("curl", ["-sf", "-c", jar, "-L", launchUrl, "-o", "/dev/null"]);
  return jar;
}
function appGet(jar, base, p) { return JSON.parse(execFileSync("curl", ["-sf", "-b", jar, `${base}${p}`], { encoding: "utf8" })); }
function appPost(jar, base, p, body) {
  return JSON.parse(execFileSync("curl", ["-sf", "-m", "600", "-b", jar, "-X", "POST", "-H", "Content-Type: application/json", "-d", JSON.stringify(body || {}), `${base}${p}`], { encoding: "utf8" }));
}

const usd = (n) => `$${Math.round(Number(n) || 0).toLocaleString("en-US")}`;
const SEV = { high: 0, warn: 1, med: 1, info: 2, low: 2 };
const TYPE_LABEL = {
  network_leak: "Non-Search spend in a Search campaign",
  landing_page: "Landing page broken",
  quiet_conversions: "Conversions gone quiet",
  disapproved_ad: "Disapproved ads",
  spend_spike: "Spend spike",
  expensive_click: "Expensive clicks yesterday",
};

function whenET(iso) {
  return new Date(iso).toLocaleString("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric" });
}

function renderDaily({ run, negatives }, base) {
  const out = [];
  const alerts = (run.alerts || []).slice().sort((a, b) => (SEV[a.severity] ?? 3) - (SEV[b.severity] ?? 3));
  const changes = alerts.filter((a) => a.type === "change");
  const issues = alerts.filter((a) => a.type !== "change");
  const pending = negatives.filter((n) => n.status === "pending");
  const oneClick = pending.filter((n) => n.klass === "junk" || n.klass === "competitor");
  const review = pending.filter((n) => n.klass === "review");
  const page = `${base}/gads-core.html?run=${run.id}`;

  out.push(`**Google Ads core check · ${whenET(run.started_at)}**`);
  out.push(`${issues.length} alert${issues.length === 1 ? "" : "s"} · ${changes.length} setting change${changes.length === 1 ? "" : "s"} · ${pending.length} negative${pending.length === 1 ? "" : "s"} waiting for approval`);
  out.push("");

  if (issues.length) {
    out.push("**Alerts**");
    const byType = new Map();
    for (const a of issues) { if (!byType.has(a.type)) byType.set(a.type, []); byType.get(a.type).push(a); }
    for (const [type, list] of byType) {
      const shown = list.slice(0, type === "expensive_click" ? 5 : 6);
      out.push(`${TYPE_LABEL[type] || type}:`);
      for (const a of shown) out.push(`- ${a.campaign ? `${a.campaign}: ` : ""}${a.text}`);
      if (list.length > shown.length) out.push(`- …and ${list.length - shown.length} more on the page`);
    }
    out.push("");
  }

  if (oneClick.length) {
    const spend = oneClick.reduce((s, n) => s + Number(n.metrics?.spend || 0), 0);
    out.push(`**Negatives ready: ${oneClick.length}** (${usd(spend)} of 90-day spend, 0 conversions, no HubSpot deals)`);
    for (const n of oneClick.slice(0, 12)) {
      out.push(`- \`${n.term}\` ${n.match_type === "PHRASE" ? "(phrase) " : ""}· ${n.campaign_name} · ${usd(n.metrics?.spend)}${n.klass === "competitor" ? " · competitor name" : ""}`);
    }
    if (oneClick.length > 12) out.push(`- …and ${oneClick.length - 12} more`);
    out.push("");
    out.push(`**[Approve all ${oneClick.length} (one click)](${page}&k=${run.batch_key}&auto=1)** · [Pick individually](${page})`);
    out.push("");
  }
  if (review.length) {
    const spend = review.reduce((s, n) => s + Number(n.metrics?.spend || 0), 0);
    out.push(`**${review.length} on-topic term${review.length === 1 ? "" : "s"} to check** (${usd(spend)}, 0 conversions). Not in the one-click set:`);
    out.push(review.slice(0, 8).map((n) => `\`${n.term}\``).join(", ") + (review.length > 8 ? ` +${review.length - 8} more` : ""));
    out.push(`[Review these](${page})`);
    out.push("");
  }

  if (changes.length) {
    out.push("**Changes since the last check**");
    for (const a of changes.slice(0, 10)) out.push(`- ${a.campaign}: ${a.text}`);
    if (changes.length > 10) out.push(`- …and ${changes.length - 10} more on the page`);
    out.push("");
  }

  if (!issues.length && !pending.length && !changes.length) out.push("All clear. No alerts, no changes, nothing to approve.");
  const errs = run.stats?.errors || [];
  if (errs.length) out.push(`_Partial run: ${errs.length} check${errs.length === 1 ? "" : "s"} failed (${errs.map((e) => e.split(":")[0]).join(", ")}). See the page._`);
  return out.join("\n").trim();
}

function renderWeekly({ run }, base) {
  const wk = run.weekly;
  const out = [];
  out.push(`**Google Ads core · weekly recommendations · ${whenET(run.started_at)}**`);
  out.push(`_Recommend-only. Nothing below is changed automatically. Window ${wk.window.start} → ${wk.window.end} (28 days); pipeline is HubSpot qualified, 90 days._`);
  out.push("");
  out.push("| Campaign | Spend (28d) | Conv | Cost/conv | vs prior 28d | Pipeline per $1 (90d) |");
  out.push("|---|---|---|---|---|---|");
  for (const r of wk.rows) {
    const trend = r.cpa28 && r.cpaPrev ? `${r.cpa28 > r.cpaPrev ? "+" : ""}${Math.round((r.cpa28 / r.cpaPrev - 1) * 100)}%` : "—";
    out.push(`| ${String(r.label).replace(/\|/g, "\\|")} | ${usd(r.spend28)} | ${Number(r.conv28).toFixed(1)} | ${r.cpa28 ? usd(r.cpa28) : "—"} | ${trend} | ${r.pipelinePerDollar90 == null ? "—" : r.pipelinePerDollar90.toFixed(2)} |`);
  }
  out.push("");
  if (wk.recs.length) {
    const tag = { high: "**Do first**", med: "**Worth doing**", low: "Consider" };
    for (const r of wk.recs) out.push(`- ${tag[r.severity] || r.severity} · ${r.campaign}: ${r.text}`);
  } else out.push("No recommendations this week.");
  out.push("");
  out.push(`[Details](${base}/gads-core.html?run=${run.id})`);
  return out.join("\n");
}

function main() {
  let svc, jar, base;
  try {
    svc = service();
    base = svc.url.replace(/\/$/, "");
    jar = newSession(svc.launch_url);
  } catch (e) {
    console.error(`cannot reach the app: ${e.message}`);
    process.exit(3);
  }
  let data;
  try {
    if (has("--trigger")) appPost(jar, base, "/api/gcore/run", { weekly: has("--weekly") });
    const id = val("--run-id");
    data = appGet(jar, base, id ? `/api/gcore/run/${id}` : "/api/gcore/latest");
  } catch (e) {
    console.error(`app request failed: ${e.message}`);
    process.exit(3);
  }
  if (has("--json")) { console.log(JSON.stringify(data)); return; }
  if (!data.run) { console.error("no gcore runs recorded yet"); process.exit(3); }
  if (has("--weekly")) {
    if (!data.run.weekly) { console.error(`run ${data.run.id} has no weekly section`); process.exit(5); }
    console.log(renderWeekly(data, base));
    return;
  }
  console.log(renderDaily(data, base));
}

if (require.main === module) main();
else module.exports = { renderDaily, renderWeekly };
