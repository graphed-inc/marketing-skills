import {
  creditEstimate,
  estimateLlmMicros,
  microsPerCredit,
} from "./ai-cost.js";
import { selectedMetaPageIds, type Platform, type Settings } from "./inputs.js";

export { microsPerCredit } from "./ai-cost.js";
export const scrapeCreatorsMicros = 2162;
const typicalMetaPageSize = 30;
// The A2 repeat pull took about six pages per competitor. Allow five
// previously saved ads per page on revisits, where provider rows also include
// unsaved ads, duplicates, and ads beyond our insert cap.
const typicalKnownAdsPerMetaPage = typicalMetaPageSize / 6;
export const homepageMicros = 1150;
export const exaMicros = 8050;
export const TOKENS_PER_CALL = 512;
export const tagBatchSize = 5;
// Five keyed rows include eleven field names and up to nine short phrases each.
export const TOKENS_PER_TAG_BATCH = 1536;
// Up to thirty named rows. Voice rows also carry a judgment and a quote excerpt.
export const TOKENS_PER_AD_BATCH = 1024;
export const TOKENS_PER_VOICE_BATCH = 2048;
export const TOKENS_PER_CONCEPT_CALL = 768;
export const conceptEvidenceLimits = {
  quotes: 15,
  quoteChars: 280,
  competitors: 25,
  hookChars: 160,
  phraseChars: 100,
  advertiserChars: 120,
};
export const cellBatchSize = 10;
export const maxLlmCallsPerRun = 180;
export const maxRetagAds = 300;
export const maxResearchAds = 100;
export const maxVoices = 80;
export const redditQueries = 3;
export const youtubeQueries = 2;

// Structured reply schemas are sent separately from the prompt text.
// Estimates include instructions and typical serialized evidence.
const BRAND_INPUT_CHARS = 4780;
const TAG_BATCH_INPUT_CHARS = 3950;
const PROFILE_INPUT_CHARS = 2000;
const MATRIX_INPUT_CHARS = 6710;
const VOICE_BATCH_INPUT_CHARS = 5065;
const AD_BATCH_INPUT_CHARS = 5705;

function modelCalls(
  inputChars: number,
  count = 1,
  maxTokens = TOKENS_PER_CALL,
  expectedTokens = maxTokens / 2,
) {
  const first = estimateLlmMicros({ inputChars, maxTokens, expectedTokens });
  // A batch can spend its second call on a full, row, or empty-batch repair.
  // The full repair can include the original reply and validation issues.
  const repair = estimateLlmMicros({
    inputChars: inputChars + maxTokens * 4 + 2048,
    maxTokens,
  });
  return {
    expected: first.expected,
    micros: first.micros + repair.micros,
    count,
  };
}

export function fitsDailyBudget(
  limit: number,
  spentMicros: number,
  nextMicros: number,
) {
  return spentMicros + nextMicros <= limit * microsPerCredit;
}

export type KnownAdCount = {
  competitor: string;
  platform: Platform;
  count: number;
};

export function estimatePull(
  config: Settings,
  mode: "first" | "quiet",
  known: KnownAdCount[] = [],
) {
  let listings = 0;
  let boundedListings = 0;
  let enrichment = 0;
  let newAds = 0;
  // Meta scans past the insert cap to check which known ads are still active.
  const initialMetaPages = Math.ceil(config.adsPerPull / typicalMetaPageSize) + 1;
  const knownMetaAds = new Map(
    known.filter(({ platform }) => platform === "meta")
      .map(({ competitor, count }) => [competitor, count]),
  );
  for (const competitor of config.competitors) {
    for (const platform of config.platforms) {
      const accounts = platform === "meta" ? selectedMetaPageIds(competitor).length : 1;
      if (!accounts) continue;
      const revisitPages = Math.ceil(
        (knownMetaAds.get(competitor.domain) ?? 0) / typicalKnownAdsPerMetaPage,
      );
      listings += platform === "meta"
        ? Math.min(config.maxMetaPages * accounts, initialMetaPages * accounts + revisitPages)
        : 1;
      boundedListings +=
        platform === "meta" ? config.maxMetaPages * accounts : config.adsPerPull;
      newAds += config.adsPerPull * accounts;
      if (platform === "google" || (platform === "meta" && config.transcripts))
        enrichment += config.adsPerPull * accounts;
    }
  }
  const expectedCalls = listings + (mode === "first" ? enrichment : 0);
  const maxTagBatches = Math.min(
    maxLlmCallsPerRun,
    Math.ceil(newAds / tagBatchSize),
  );
  const tags = modelCalls(
    TAG_BATCH_INPUT_CHARS,
    mode === "first" ? maxTagBatches : 0,
    TOKENS_PER_TAG_BATCH,
  );
  const maxTools = (boundedListings + enrichment) * scrapeCreatorsMicros;
  const totals = creditEstimate(
    expectedCalls * scrapeCreatorsMicros,
    [tags],
    maxTools,
  );
  const googleByDomain = config.platforms.includes("google")
    ? config.competitors.filter(({ googleAdvertiserId }) => !googleAdvertiserId)
    : [];
  return {
    ...totals,
    ...(googleByDomain.length
      ? {
          note: `Google lists by domain for ${googleByDomain.map(({ name }) => name).join(", ")}. The listing includes the domain lookup, with no separate advertiser search charge.`,
        }
      : {}),
    maxCredits: (maxTools + maxTagBatches * tags.micros) / microsPerCredit,
    maxLlmCalls: Math.min(maxLlmCallsPerRun, maxTagBatches * 2),
    listingCalls: listings,
    maxListingCalls: boundedListings,
    maxEnrichmentCalls: enrichment,
  };
}

export function estimateResolve(competitors: number) {
  return creditEstimate(competitors * 3 * scrapeCreatorsMicros);
}

export function estimateResearch(
  exa: boolean,
  ads = maxResearchAds,
  storedVoices?: number,
  reuseMatrix = false,
) {
  const reuse = storedVoices !== undefined;
  const micros = reuse
    ? 0
    : (redditQueries + youtubeQueries) * 2 * scrapeCreatorsMicros +
      (exa ? exaMicros : 0);
  const calls = [
    modelCalls(PROFILE_INPUT_CHARS, reuse ? 0 : 1),
    modelCalls(MATRIX_INPUT_CHARS, reuseMatrix ? 0 : 1),
    modelCalls(
      VOICE_BATCH_INPUT_CHARS,
      Math.ceil((storedVoices ?? maxVoices) / cellBatchSize),
      TOKENS_PER_VOICE_BATCH,
      350,
    ),
    modelCalls(
      AD_BATCH_INPUT_CHARS,
      Math.ceil(Math.min(ads, maxResearchAds) / cellBatchSize),
      TOKENS_PER_AD_BATCH,
      TOKENS_PER_CALL / 2,
    ),
  ];
  const totals = creditEstimate(micros, calls, reuse ? 0 : micros + homepageMicros);
  return {
    ...totals,
    maxLlmCalls: totals.llmCalls * 2,
    redditQueries: reuse ? 0 : redditQueries,
    youtubeQueries: reuse ? 0 : youtubeQueries,
    commentsPerQuery: reuse ? 0 : 1,
    exaCalls: exa && !reuse ? 1 : 0,
  };
}

export const brandDraftEstimate = creditEstimate(
  0,
  [modelCalls(BRAND_INPUT_CHARS)],
  homepageMicros,
);
// Instructions, brand/product profile, and gap label.
const conceptPromptChars = 1660;
// Quote IDs and JSON framing add about 20 chars per quote and 50 per competitor.
const typicalConceptChars =
  conceptPromptChars + conceptEvidenceLimits.quotes * (180 + 20) + 15 * (140 + 50);
const maxConceptChars =
  conceptPromptChars + conceptEvidenceLimits.quotes * (conceptEvidenceLimits.quoteChars + 20) +
  conceptEvidenceLimits.competitors * (
    conceptEvidenceLimits.hookChars + conceptEvidenceLimits.phraseChars * 2 +
    conceptEvidenceLimits.advertiserChars + 50
  );
// A repair adds a short instruction and reuses the original evidence.
const maxConceptRepairChars = maxConceptChars + 120;
export const conceptsEstimate = creditEstimate(0, [{
  count: 1,
  // Three scripts and hooks with their product claims, citations, and supporting quote IDs.
  expected: estimateLlmMicros({
    inputChars: typicalConceptChars,
    maxTokens: TOKENS_PER_CONCEPT_CALL,
    expectedTokens: 495,
  }).expected,
  micros: estimateLlmMicros({
    inputChars: maxConceptChars,
    maxTokens: TOKENS_PER_CONCEPT_CALL,
  }).micros + estimateLlmMicros({
    inputChars: maxConceptRepairChars,
    maxTokens: TOKENS_PER_CONCEPT_CALL,
  }).micros,
}]);
export const retagEstimate = creditEstimate(0, [
  modelCalls(TAG_BATCH_INPUT_CHARS, Math.ceil(maxRetagAds / tagBatchSize), TOKENS_PER_TAG_BATCH),
]);
