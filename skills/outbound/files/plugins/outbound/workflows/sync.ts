import { withStepContext, type StepContext } from "@graphed/cloud-sdk";
import {
  MAX_LEAD_PAGES_PER_CAMPAIGN,
  readCampaignStats,
  readLeadPage,
  readRecentMail,
  type GatewayFetch,
} from "../instantly.js";
import type { Settings } from "../settings-shared.js";
import { loadSetup, lockOutbound } from "../storage.js";
import { storeCampaigns, storeLeads, storeMessages } from "../sync-storage.js";

type Setup = Awaited<ReturnType<typeof loadSetup>>;
type SyncRun = { scheduled: boolean; service: string; campaignIds: string[] };

const stopped = { synced: 0, messages: 0, truncated: false, enabled: false };

function canSync({ step, config }: Setup, scheduled: boolean, service: string) {
  return (
    step === "done" &&
    config.externalService === service &&
    (!scheduled || config.sync)
  );
}

/** Reads one page from Instantly and saves it, unless the setup changed meanwhile. */
async function savePage<Page>(
  { db, settings, tools }: StepContext<Settings>,
  scheduled: boolean,
  read: (fetch: GatewayFetch, config: Settings) => Promise<Page>,
  store: (page: Page, config: Settings) => Promise<void>,
  expectedService?: string,
) {
  const before = await loadSetup(db, settings);
  const service = expectedService ?? before.config.externalService;
  if (!canSync(before, scheduled, service)) return null;
  const page = await read(tools.fetch, before.config);
  await lockOutbound(db);
  const current = await loadSetup(db, settings);
  if (!canSync(current, scheduled, service)) return null;
  await store(page, current.config);
  return { page, config: before.config };
}

export async function syncStep(scheduled: boolean) {
  "use step";
  return withStepContext(async (context: StepContext<Settings>) => {
    const saved = await savePage(
      context,
      scheduled,
      (fetch, config) => readCampaignStats(fetch, config.externalService),
      ({ campaigns }, config) => storeCampaigns(context.db, campaigns, config),
    );
    if (!saved) return null;
    const run: SyncRun = {
      scheduled,
      service: saved.config.externalService,
      campaignIds: [...new Set(saved.config.campaignIds)],
    };
    return {
      run,
      synced: saved.page.campaigns.length,
      truncated: saved.page.truncated,
    };
  });
}

async function syncLeadPage(
  { scheduled, service }: SyncRun,
  campaignId: string,
  cursor: string | null,
) {
  "use step";
  return withStepContext(async (context: StepContext<Settings>) => {
    const saved = await savePage(
      context,
      scheduled,
      (fetch) => readLeadPage(fetch, service, campaignId, cursor),
      ({ leads }) => storeLeads(context.db, leads),
      service,
    );
    return saved && { next: saved.page.next };
  });
}

async function syncRecentMail({ scheduled, service, campaignIds }: SyncRun) {
  "use step";
  return withStepContext(async (context: StepContext<Settings>) => {
    const saved = await savePage(
      context,
      scheduled,
      (fetch) => readRecentMail(fetch, service, campaignIds),
      async ({ leads, messages }) => {
        // The send guards read a lead's status, so it is saved with its mail.
        await storeLeads(context.db, leads);
        await storeMessages(context.db, messages);
      },
      service,
    );
    return (
      saved && {
        messages: saved.page.messages.length,
        truncated: saved.page.truncated,
      }
    );
  });
}

/** Each page is its own step, so a failed page is retried without rereading the others. */
export async function runSync(scheduled: boolean) {
  const started = await syncStep(scheduled);
  if (!started) return stopped;
  const { run, synced } = started;
  let truncated = started.truncated;
  for (const campaignId of run.campaignIds) {
    let cursor: string | null = null;
    for (let page = 0; page < MAX_LEAD_PAGES_PER_CAMPAIGN; page++) {
      const saved: { next: string | null } | null = await syncLeadPage(
        run,
        campaignId,
        cursor,
      );
      if (!saved) return stopped;
      cursor = saved.next;
      if (!cursor) break;
    }
    truncated ||= Boolean(cursor);
  }
  const mail = await syncRecentMail(run);
  if (!mail) return stopped;
  return {
    synced,
    messages: mail.messages,
    truncated: truncated || mail.truncated,
    enabled: true,
  };
}

export async function syncWorkflow() {
  "use workflow";
  return runSync(false);
}
