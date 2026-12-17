import { progress, withStepContext, type StepContext } from "@graphed/cloud-sdk";
import {
  tagAds,
  type TaggedAd,
  untaggedSummary,
  type UntaggedAd,
} from "../analysis.js";
import { maxRetagAds } from "../budget.js";
import { lockCompetitorSummaries, refreshCompetitorSummary } from "../competitor-summaries.js";
import type { Competitor, Platform, Settings } from "../inputs.js";
import {
  adId,
  knownIds,
  saveListing,
  saveTags,
  selectForTag,
} from "../library.js";
import { workspaceSettings } from "../setup-storage.js";
import { DailyLimitError, listAds } from "../sources.js";
import { askModel, paidReader } from "./paid-tools.js";
import { beginRun, failRun, completeRun } from "./run-storage.js";

async function knownAds(competitor: string, platform: Platform) {
  "use step";
  return withStepContext(({ db }) => knownIds(db, competitor, platform));
}

async function storeListing(
  competitor: Competitor,
  platform: Platform,
  listing: Awaited<ReturnType<typeof listAds>>,
) {
  "use step";
  await withStepContext(async (ctx: StepContext<Settings>) => {
    await lockCompetitorSummaries(ctx.db);
    await saveListing(ctx.db, competitor, platform, listing);
    await refreshCompetitorSummary(ctx, (await workspaceSettings(ctx)).competitors);
  });
}

async function tagCandidates(ids: string[]) {
  "use step";
  return withStepContext(async ({ db }) =>
    (await selectForTag(db, ids, ids.length || maxRetagAds)).map(
      ({ id, ...ad }) => ({ id, ad }),
    ),
  );
}

async function storeTags(tagged: TaggedAd[]) {
  "use step";
  await withStepContext(async (ctx: StepContext<Settings>) => {
    await lockCompetitorSummaries(ctx.db);
    await saveTags(ctx.db, tagged);
    await refreshCompetitorSummary(ctx, (await workspaceSettings(ctx)).competitors);
  });
}

async function collect(config: Settings) {
  const ids: string[] = [];
  const listings: {
    competitor: string;
    platform: Platform;
    newAds: number;
    seen: number;
    inactive: number;
    complete: boolean;
    partial: boolean;
    warnings: string[];
  }[] = [];
  let observedListings = 0;
  let budgetStopped = false;
  const read = paidReader("listing", config.dailyCreditLimit);
  const now = Date.now();
  for (const competitor of config.competitors) {
    for (const platform of config.platforms) {
      await progress({
        message: `Reading ${competitor.name} ads on ${platform}`,
      });
      const known = await knownAds(competitor.domain, platform);
      const listing = await listAds(
        platform,
        competitor,
        new Set(known),
        {
          cap: config.adsPerPull,
          maxMetaPages: config.maxMetaPages,
          transcripts: config.transcripts,
          now,
        },
        read,
      );
      await storeListing(competitor, platform, listing);
      if (listing.observed) observedListings++;
      ids.push(
        ...listing.fresh.map(({ externalId }) =>
          adId(competitor.domain, platform, externalId),
        ),
      );
      listings.push({
        competitor: competitor.domain,
        platform,
        newAds: listing.fresh.length,
        seen: listing.seen.length,
        inactive: listing.inactive.length,
        complete: listing.complete,
        partial: listing.partial,
        warnings: listing.warnings,
      });
      if (listing.budgetStopped) budgetStopped = true;
    }
  }
  let tagged = 0;
  const untagged: UntaggedAd[] = [];
  const warnings: string[] = [];
  if (ids.length) {
    await progress({
      message: `Tagging ${ids.length} new ads from their text`,
    });
    try {
      const result = await tagAds(
        await tagCandidates(ids),
        askModel("ad-tags", config.dailyCreditLimit),
        async (batch) => {
          await storeTags(batch);
          tagged += batch.length;
        },
        warnings,
      );
      tagged = result.tagged.length;
      untagged.push(...result.untagged);
    } catch (error) {
      if (!(error instanceof DailyLimitError)) throw error;
      budgetStopped = true;
    }
  }
  if (ids.length && !tagged && !budgetStopped)
    throw new Error(
      `No new ads could be tagged: ${untagged[0]?.reason ?? "no valid rows"}`,
    );
  return {
    newAds: ids.length,
    tagged,
    untagged: ids.length - tagged,
    untaggedReasons: untaggedSummary(untagged),
    observedListings,
    budgetStopped,
    listings,
    warnings,
  };
}

async function pull(kind: "pull" | "daily-pull", attempt?: string) {
  const run = await beginRun(kind, attempt);
  if (!run) return { skipped: true };
  try {
    const result = await collect(run.config);
    await completeRun(result);
    return result;
  } catch (error) {
    return failRun(error instanceof Error ? error : new Error("Run failed"));
  }
}

export async function runPull(input: { confirmed: true; attempt?: string }) {
  "use workflow";
  return pull("pull", input.attempt);
}

export async function runDailyPull() {
  "use workflow";
  return pull("daily-pull");
}

export async function runRetag(input: { confirmed: true; ids: string[] }) {
  "use workflow";
  const run = await beginRun("retag");
  if (!run) throw new Error("Could not start re-tagging");
  try {
    const items = await tagCandidates(input.ids);
    await progress({ message: `Tagging ${items.length} ads from their text` });
    const result = await tagAds(
      items,
      askModel("ad-tags", run.config.dailyCreditLimit, run.id),
      storeTags,
    );
    if (items.length && !result.tagged.length)
      throw new Error(
        `No ads could be tagged: ${result.untagged[0]?.reason ?? "no valid rows"}`,
      );
    const summary = {
      requested: items.length,
      tagged: result.tagged.length,
      untagged: items.length - result.tagged.length,
      untaggedReasons: untaggedSummary(result.untagged),
      warnings: result.warnings,
    };
    await completeRun(summary);
    return summary;
  } catch (error) {
    return failRun(error instanceof Error ? error : new Error("Run failed"));
  }
}
