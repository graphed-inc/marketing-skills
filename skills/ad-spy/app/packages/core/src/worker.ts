// @ts-nocheck
// Background work inside the web server (started from packages/dashboard/boot.ts):
//   - Gemini analysis queue for new ads
//   - link ads to landing pages and analyze new pages
//   - map newly analyzed ads into the persona matrix
//   - resume a market research run cut off by a redeploy
// Each loop runs when wake() reports new work and otherwise looks every few minutes (see loop.ts),
// so an app nobody is using leaves its database alone.
// The daily cron only pulls; this worker does the rest even when the cron is not running.
import { analysisBusy, startAnalysis } from "./analyze";
import { resumeMarkets, tagAds, researching } from "./research";
import { currentMarket } from "./gaps";
import { startPages } from "./landing";
import { startLoop } from "./loop";

type WorkerGlobal = typeof globalThis & { __adSpyWorker?: boolean };

// A market counts as stopped after 2 minutes without a heartbeat.
const STALE_MARKET_MS = 150_000;

export function startWorker(): void {
  const g = globalThis as WorkerGlobal;
  if (g.__adSpyWorker) return; // Next dev hot-reloads re-run boot
  g.__adSpyWorker = true;
  startAnalysis();
  startPages();

  let started = false;
  startLoop(async () => {
    await resumeMarkets();
    // A restart just after a heartbeat skips that market once. Look again when it is stale.
    const first = !started;
    started = true;
    return first;
  }, { gapMs: STALE_MARKET_MS, onError: (e) => console.error("resume markets:", e.message) });

  startLoop(async () => {
    const m = await currentMarket();
    const mapped = m && m.status === "done" && !researching() ? await tagAds(m.id, console.log) : 0;
    return mapped > 0 || analysisBusy(); // map a long batch as it goes
  }, { gapMs: 60_000, delayMs: 60_000, onError: (e) => console.error("map ads:", e.message) });
}
