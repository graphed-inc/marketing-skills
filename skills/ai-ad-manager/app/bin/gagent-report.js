#!/usr/bin/env node
// Render the daily Testers digest for a chat channel.
//
// Same bridge as bin/gcore-report.js: the cloud job (jobs.google-ads-daily) runs
// the agent, which makes its Testers/Winners changes itself — except budget
// increases, which wait for human approval on the Changes tab. This tool signs
// into the private app with a Graphed session cookie, reads
// /api/gads-agent/digest and prints markdown. Whatever posts to your chat tool
// (a scheduled Claude routine, a script) posts it byte for byte. No chat
// credentials anywhere in this project.
//
// Usage:
//   node bin/gagent-report.js           # latest run → message (stdout)
//   node bin/gagent-report.js --json    # raw digest JSON (routine preflight)
//
// Exit codes: 0 ok · 3 app unreachable / not signed in / no runs

const { execFileSync } = require("child_process");
const path = require("path");
const os = require("os");

const args = process.argv.slice(2);
const has = (f) => args.includes(f);

function service() {
  const json = execFileSync("graphed", ["services", "list", "--format", "json"], { encoding: "utf8", cwd: path.join(__dirname, "..") });
  const svc = JSON.parse(json).services.find((s) => s.name === "web");
  if (!svc || !svc.launch_url) throw new Error("could not resolve the web service from `graphed services list`");
  return svc;
}
function newSession(launchUrl) {
  const jar = require("./_app").cookieJar("gagentreport");
  execFileSync("curl", ["-sf", "-c", jar, "-L", launchUrl, "-o", "/dev/null"]);
  return jar;
}
function appGet(jar, base, p) { return JSON.parse(execFileSync("curl", ["-sf", "-m", "180", "-b", jar, `${base}${p}`], { encoding: "utf8" })); }

const usd = (n) => `$${Math.round(Number(n) || 0).toLocaleString("en-US")}`;
const num = (n) => (Number(n) || 0).toLocaleString("en-US", { maximumFractionDigits: 1 });
function whenET(iso) {
  return new Date(iso).toLocaleString("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric" });
}
function pct(a, b) {
  if (!b) return null;
  return Math.round((a / b - 1) * 100);
}

// Yesterday vs the prior-7-day daily average, for one campaign.
function vsLine(b) {
  const y = b.yesterday, p = b.prior7;
  const avgClk = p.clk / 7, avgImpr = p.impr / 7;
  const dc = pct(y.clk, avgClk), di = pct(y.impr, avgImpr);
  const cpc = y.cpc == null ? "—" : `$${y.cpc.toFixed(0)}`;
  const pcpc = p.cpc == null ? "—" : `$${p.cpc.toFixed(0)}`;
  return { dc, di, text: `${num(y.impr)} impr (${di == null ? "—" : `${di > 0 ? "+" : ""}${di}%`}), ${num(y.clk)} clicks (${dc == null ? "—" : `${dc > 0 ? "+" : ""}${dc}%`}), CPC ${cpc} vs ${pcpc}` };
}

function render(d, base) {
  const out = [];
  const page = `${base}/#gagent?tab=changes`;
  const m = d.metrics;
  const t = m.testing;
  const run = d.run;

  out.push(`**${d.client.testingName} · daily update · ${run ? whenET(run.startedAt) : "no run"}**`);
  if (!d.writesEnabled) out.push("_Preview mode: nothing below was actually changed in Google Ads._");
  if (run && run.status !== "succeeded") out.push(`⚠️ Today's agent run **${run.status}**: ${String(run.report || "").split("\n")[0].slice(0, 200)}`);
  if (run && String(run.report || "").startsWith("SKIPPED")) out.push(`Agent is paused in config: ${run.report.slice(0, 200)}`);

  // Spend checkpoint (since re-enable)
  const s = t.sinceStart;
  if (m.checkpointSpend && s.spend >= m.checkpointSpend && s.conv < 1) {
    out.push(`🔴 **Checkpoint hit:** Testers has spent ${usd(s.spend)} since ${m.since} with 0 conversions. Your call: keep going, change the plan, or pause it. The agent will not pause the campaign itself.`);
  }
  out.push("");

  out.push(`**Performance** (warehouse through ${m.asOf})`);
  out.push(`| | Spend | Clicks | Conv | CPA |`);
  out.push(`|---|---|---|---|---|`);
  const row = (label, b) => `| ${label} | ${usd(b.spend)} | ${num(b.clk)} | ${num(b.conv)} | ${b.cpa == null ? "—" : usd(b.cpa)} |`;
  out.push(row("Testers · yesterday", t.yesterday));
  out.push(row(`Testers · since ${m.since.slice(5)}`, s));
  if (d.metrics.winners.sinceStart.spend > 0) out.push(row(`Winners · since ${m.since.slice(5)}`, d.metrics.winners.sinceStart));
  // Testers may use campaign goals (signals.testing_actions); Winners stays on account goals.
  const tAct = (d.client.testingActions || ["HubSpot - Prospect", "HubSpot - Pipeline"]).join(" + ");
  const wAct = (d.client.winnersActions || ["HubSpot - Prospect", "HubSpot - Pipeline"]).join(" + ");
  out.push(tAct === wAct
    ? `_Conv = ${wAct} (lags a few days). Promotion bar: ${usd(d.client.targetCpa)} CPA._`
    : `_Testers conv = ${tAct} (same-day). Winners conv = ${wAct} (lags a few days). Promotion bar: ${usd(d.client.targetCpa)} per Testers conv._`);
  out.push("");

  // Changes the agent made today
  const applied = d.changes.filter((c) => c.state === "applied" || c.state === "preview");
  const queued = d.changes.filter((c) => c.state === "pending").concat(d.pending || []);
  if (applied.length) {
    out.push(`**Changes made today (${applied.length})**`);
    for (const c of applied.slice(0, 15)) {
      const undo = c.canUndo ? ` · [Undo](${page}&undo=${c.id})` : "";
      out.push(`- ${c.summary}${undo}`);
      if (c.reason) out.push(`  _${c.reason}_`);
    }
    if (applied.length > 15) out.push(`- …and ${applied.length - 15} more on the [Changes tab](${page})`);
  } else {
    out.push("**Changes made today:** none. The agent didn't find anything worth changing.");
  }
  out.push("");

  if (queued.length) {
    out.push(`**Waiting for your approval (${queued.length})**`);
    for (const c of queued) {
      out.push(`- ${c.summary} · [Approve or reject](${page}&approve=${c.id})`);
      if (c.reason) out.push(`  _${c.reason}_`);
    }
    out.push("");
  }

  // Is Testers taking traffic from the neighbours?
  if (m.watch && m.watch.length) {
    out.push("**Neighbour check** (yesterday vs prior 7-day average)");
    for (const w of m.watch) {
      const v = vsLine(w);
      const flag = v.dc != null && v.dc <= -40 ? " ⚠️" : "";
      out.push(`- ${w.name}: ${v.text}${flag}`);
    }
    out.push("");
  }

  const refused = (d.blocked || []).length;
  out.push(`[Open the Changes tab](${page})${refused ? ` · ${refused} attempt${refused === 1 ? "" : "s"} refused by the guardrails` : ""}`);
  return out.join("\n").trim();
}

function main() {
  let jar, base;
  try {
    const svc = service();
    base = svc.url.replace(/\/$/, "");
    jar = newSession(svc.launch_url);
  } catch (e) {
    console.error(`cannot reach the app: ${e.message}`);
    process.exit(3);
  }
  let data;
  try {
    data = appGet(jar, base, "/api/gads-agent/digest");
  } catch (e) {
    console.error(`app request failed: ${e.message}`);
    process.exit(3);
  }
  if (has("--json")) { console.log(JSON.stringify(data)); return; }
  if (!data.run) { console.error("no google-ads agent runs recorded yet"); process.exit(3); }
  console.log(render(data, base));
}

if (require.main === module) main();
else module.exports = { render };
