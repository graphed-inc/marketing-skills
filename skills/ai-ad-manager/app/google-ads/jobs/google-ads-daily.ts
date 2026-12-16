import { destroyDb } from "../core/db/index";
import { runAdsAgent } from "../core/google-ads/run";

// Entrypoint for the google-ads-daily cron job in graphed.yaml.
// Local: `graphed dev run -- npm run job:google-ads-daily`.
// Cloud: `graphed jobs run google-ads-daily`.
// Timeouts: without them a run can hang for 40+ min with no output — every
// fetch in the agent (Ads API, warehouse, OpenRouter) would have no timeout,
// and the trace is only saved at the end. So: any fetch without its
// own signal gives up after 2 min, and the whole run is capped at 20 min.
const FETCH_TIMEOUT_MS = 120_000;
const RUN_TIMEOUT_MS = 20 * 60_000;
const baseFetch = globalThis.fetch;
globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) =>
  baseFetch(input, init?.signal ? init : { ...init, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })) as typeof fetch;

async function main(): Promise<void> {
  const watchdog = setTimeout(() => {
    console.error(`google-ads-daily: run exceeded ${RUN_TIMEOUT_MS / 60000} min — exiting`);
    process.exit(1);
  }, RUN_TIMEOUT_MS);
  watchdog.unref();
  const result = await runAdsAgent();
  console.log(result.report);
  await destroyDb();
  if (result.infrastructure || result.status === "failed") {
    process.exit(1);
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
