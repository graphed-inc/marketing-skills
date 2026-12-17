import {
  creditEstimate,
  microsPerCredit,
  estimateLlmMicros,
} from "./ai-cost.js";
import { z } from "zod";
import {
  competitors,
  domain,
  entityId,
  language,
  location,
  projectDetails,
  keywords,
} from "./inputs.js";
import {
  lighthousePagesPerProject,
  scheduledLighthouseRequestCap,
} from "./audit.js";
import { scheduledRankRequestCap } from "./rankings.js";
import { listRefreshKeywordCap } from "./lists-shared.js";
import { selectCompetitors, matchesDomain } from "./market.js";
import {
  autocompleteMetricLimit,
  autocompletePrefixes,
  keywordBatchSize,
  relatedKeywordLimit,
  rankedKeywordPageSize,
  rankedKeywordSampleSize,
  relevantPageSize,
} from "./keywords.js";
import {
  backlinkCallMicros,
  backlinkPageSize,
  backlinkProfileCallMicros,
  keywordOverviewMicros,
  labsToolMicros,
  linkGapPageMicros,
} from "./tool-results.js";

export const firstResearchInput = z.strictObject({
  confirmed: z.literal(true),
  attempt: entityId,
});
const researchOptions = {
  competitors: competitors.min(1).optional(),
  barrierTop: z.number().int().min(0).max(20).default(5),
};
export const researchRunInput = z.union([
  firstResearchInput.extend(researchOptions),
  z.strictObject({
    confirmed: z.literal(true),
    projectId: entityId,
    ...researchOptions,
  }),
]);
export const draftSetupInput = firstResearchInput.extend({ domain });

export function firstResearchScope(
  project: { domain: string; competitors: string[] },
  input: { competitors?: string[]; barrierTop?: number },
) {
  return {
    competitors: selectCompetitors(project, input.competitors),
    barrierTop: input.barrierTop ?? 5,
  };
}

const genericSites = [
  "wikipedia.org",
  "wikimedia.org",
  "reddit.com",
  "youtube.com",
  "youtu.be",
  "nytimes.com",
  "washingtonpost.com",
  "theguardian.com",
  "bbc.com",
  "bbc.co.uk",
  "cnn.com",
  "reuters.com",
  "apnews.com",
  "forbes.com",
  "bloomberg.com",
  "wsj.com",
  "usatoday.com",
  "npr.org",
  "newsweek.com",
  "businessinsider.com",
  "abcnews.go.com",
  "cnbc.com",
  "stackoverflow.com",
  "stackexchange.com",
  "facebook.com",
  "instagram.com",
  "tiktok.com",
  "linkedin.com",
  "quora.com",
  "medium.com",
  "amazon.com",
  "ebay.com",
  "google.com",
  "yahoo.com",
  "pinterest.com",
  "yelp.com",
];
export const splitTerms = (value: string) =>
  value
    .split(/[,\n]/)
    .map((term) => term.trim())
    .filter(Boolean);

export function businessCompetitors(site: string, candidates: string[]) {
  return [
    ...new Set(
      candidates.flatMap((candidate) => {
        const parsed = domain.safeParse(candidate);
        return parsed.success &&
          !matchesDomain(parsed.data, site) &&
          !genericSites.some((generic) => matchesDomain(parsed.data, generic))
          ? [parsed.data]
          : [];
      }),
    ),
  ].slice(0, 6);
}

export const SETUP_DRAFT_MODEL = "anthropic/claude-haiku-4.5";
export const TOKENS_PER_SETUP_DRAFT = 450;
// Setup instructions, domain, and a typical homepage excerpt.
const SETUP_DRAFT_INPUT_CHARS = 6600;

export const siteSetup = z.object({ domain, location, language });
export const aboutSetup = z.object({
  about: projectDetails.about.min(1),
  competitors: z
    .string()
    .max(2000)
    .refine((value) => {
      const terms = splitTerms(value);
      return (
        terms.length >= 1 &&
        terms.length <= 6 &&
        terms.every((term) => domain.safeParse(term).success)
      );
    }, "Enter one to six valid competitor domains"),
});
export const sourcesSetup = z.object({
  gscSite: z
    .string()
    .max(500)
    .refine((value) => value !== "auto", "Select a site or None"),
  ga4Property: z
    .string()
    .max(200)
    .refine((value) => value !== "auto", "Select a property or None"),
});
export const brandSetup = z.object({
  brandTerms: z
    .string()
    .max(2000)
    .refine(
      (value) => keywords.safeParse(splitTerms(value)).success,
      "Enter up to 50 brand terms",
    ),
});

export const setupValues = siteSetup.extend({
  ...aboutSetup.shape,
  ...brandSetup.shape,
  gscSite: z.string().max(500),
  ga4Property: z.string().max(200),
  domain: z.string().max(253),
  about: projectDetails.about,
  competitors: z.string().max(2000),
  warning: z.string().max(500),
});
export const setupSteps = [
  "site",
  "draft",
  "about",
  "sources",
  "brand",
  "research",
  "shortlist",
] as const;
export const setupState = z.strictObject({
  step: z.enum(setupSteps).nullable(),
  values: setupValues,
  pending: entityId.optional(),
});
export type SeoSetup = z.output<typeof setupState>;

export function canOpenSeoWorkspace(setup: Pick<SeoSetup, "step">) {
  return setup.step === null;
}

export const setupUpdate = setupState.extend({
  revision: z.number().int().min(0),
});

const pageOneMicros = 13_938 + 2_300 + 1_150 + 28_014;
const typicalOwnRows = 30;
// The lower end models a small sample when there is no stored count.
const lowCompetitorRows = 150;

function labsSampleMicros(
  rows: number,
  pageSize: number,
  cost = labsToolMicros,
) {
  const calls = Math.max(1, Math.ceil(rows / pageSize));
  return (calls - 1) * cost(pageSize) + cost(rows - (calls - 1) * pageSize);
}

function rankedSampleMicros(rows: number) {
  return labsSampleMicros(
    Math.min(rows, rankedKeywordSampleSize),
    rankedKeywordPageSize,
  );
}

type KeywordGapEstimateOptions = {
  ownKeywordCount?: number;
  ownFirstPullCached?: boolean;
  competitorKeywordCounts?: Record<string, number>;
};
const fullRankedSample = rankedSampleMicros(rankedKeywordSampleSize);

export function firstResearchEstimate(
  competitors: string[],
  barrierTop = 5,
  ownKeywordCount?: number,
  competitorKeywordCounts?: Record<string, number>,
) {
  // First research reuses the one own-domain sample from site overview.
  const gap = estimateKeywordGap(
    competitors,
    barrierTop,
    { ownFirstPullCached: true, competitorKeywordCounts },
    false,
  );
  const overview = siteOverviewEstimate(ownKeywordCount);
  return {
    ...creditEstimate(
      Math.round((gap.toolCredits + overview.toolCredits) * microsPerCredit),
      [],
      Math.round((gap.maxCredits + overview.maxCredits) * microsPerCredit),
    ),
    competitorSizeUncertain: gap.competitorSizeUncertain,
  };
}

export function keywordGapEstimate(
  competitors: string[],
  barrierTop: number,
  options: KeywordGapEstimateOptions = {},
) {
  return estimateKeywordGap(competitors, barrierTop, options, true);
}

function estimateKeywordGap(
  competitors: string[],
  barrierTop: number,
  {
    ownKeywordCount,
    ownFirstPullCached,
    competitorKeywordCounts,
  }: KeywordGapEstimateOptions,
  allowSecondOwnSample: boolean,
) {
  const ownRows = ownKeywordCount ?? typicalOwnRows;
  const ownSecondRows = allowSecondOwnSample
    ? Math.max(0, ownRows - rankedKeywordSampleSize)
    : 0;
  const barrier = barrierTop * pageOneMicros;
  const counts = competitors.map((domain) => competitorKeywordCounts?.[domain]);
  const competitorMicros = counts.reduce<number>(
    (micros, count) => micros + rankedSampleMicros(count ?? lowCompetitorRows),
    0,
  );
  return {
    ...creditEstimate(
      (ownFirstPullCached ? 0 : rankedSampleMicros(ownRows)) +
        (ownSecondRows ? rankedSampleMicros(ownSecondRows) : 0) +
        competitorMicros +
        barrier,
      [],
      (ownFirstPullCached ? 0 : fullRankedSample) +
        (allowSecondOwnSample ? fullRankedSample : 0) +
        competitors.length * fullRankedSample +
        barrier,
    ),
    competitorSizeUncertain: counts.includes(undefined),
  };
}

export const setupDraftEstimate = creditEstimate(0, [
  {
    ...estimateLlmMicros({
      model: SETUP_DRAFT_MODEL,
      inputChars: SETUP_DRAFT_INPUT_CHARS,
      maxTokens: TOKENS_PER_SETUP_DRAFT,
    }),
    count: 1,
  },
]);
const rankRequestMicros = 1150;

export function dailyTrackingEstimate(keywords: number, scheduled = false) {
  const cap = scheduled ? scheduledRankRequestCap : Infinity;
  return creditEstimate(
    Math.min(keywords, cap) * rankRequestMicros,
    [],
    Math.min(keywords * 2, cap) * rankRequestMicros,
  );
}

export const scheduledRankCheckMaximum = creditEstimate(
  scheduledRankRequestCap * rankRequestMicros,
);

const lighthouseRequestMicros = 5750;

export const weeklyAuditEstimate = creditEstimate(
  lighthousePagesPerProject * lighthouseRequestMicros,
);
export const scheduledLighthouseMaximum = creditEstimate(
  scheduledLighthouseRequestCap * lighthouseRequestMicros,
);

export function linkGapEstimate(competitorCount: number, maxRows: number) {
  const pages = Math.ceil(maxRows / backlinkPageSize);
  const combined = Number(competitorCount > 1);
  const maxCalls = (competitorCount + combined) * pages;
  // Model the 42-call, four-competitor ledger example: most single-target
  // pages fill up, while the shared intersection tends to end sooner.
  const typicalCalls =
    competitorCount * Math.ceil(pages * 0.9) +
    combined * Math.max(1, Math.floor(pages * 0.6));
  return {
    ...creditEstimate(
      typicalCalls * linkGapPageMicros,
      [],
      maxCalls * linkGapPageMicros,
    ),
    typicalCalls,
    maxCalls,
  };
}

export function backlinksEstimate(competitorCount: number, maxRows: number) {
  const pages = Math.ceil(maxRows / backlinkPageSize);
  // Site and competitor summaries, two histories, and four paged views.
  const fixedCalls = competitorCount + 3;
  const typicalCalls = fixedCalls + 4;
  const maxCalls = fixedCalls + 4 * pages;
  return {
    ...creditEstimate(
      typicalCalls * backlinkProfileCallMicros,
      [],
      maxCalls * backlinkCallMicros(backlinkPageSize),
    ),
    typicalCalls,
    maxCalls,
  };
}

export function keywordResearchEstimate(limit: number) {
  const ideasMicros = labsSampleMicros(limit, keywordBatchSize);
  const autocompleteMicros = autocompletePrefixes.length * 1150;
  const firstRelatedPage = labsToolMicros(Math.min(limit, keywordBatchSize));
  return {
    ...creditEstimate(
      2 * ideasMicros +
        autocompleteMicros +
        firstRelatedPage +
        labsToolMicros(keywordBatchSize),
      [],
      2 * ideasMicros +
        autocompleteMicros +
        labsSampleMicros(
          Math.min(limit, relatedKeywordLimit),
          keywordBatchSize,
        ) +
        labsSampleMicros(autocompleteMetricLimit, keywordBatchSize),
    ),
    ideasCredits: ideasMicros / microsPerCredit,
    suggestionsCredits: ideasMicros / microsPerCredit,
  };
}

export const serpCheckEstimate = creditEstimate(pageOneMicros);

export function siteOverviewEstimate(ownKeywordCount?: number) {
  return creditEstimate(
    labsToolMicros(1) +
      labsSampleMicros(30, relevantPageSize) +
      rankedSampleMicros(ownKeywordCount ?? typicalOwnRows),
    [],
    labsToolMicros(1) +
      labsSampleMicros(300, relevantPageSize) +
      fullRankedSample,
  );
}

export function localGridEstimate(size: number) {
  return creditEstimate((1 + size ** 2) * 1150);
}

export function siteAuditEstimate(maxPages: number, lighthouse: boolean) {
  return creditEstimate(
    lighthouse
      ? Math.min(lighthousePagesPerProject, 1 + maxPages) * lighthouseRequestMicros
      : 0,
  );
}

export function listRefreshEstimate(keywords: number) {
  const selected = Math.min(keywords, listRefreshKeywordCap);
  return creditEstimate(
    selected
      ? labsSampleMicros(selected, keywordBatchSize, keywordOverviewMicros)
      : 0,
  );
}

export const listCompetitorEstimate = creditEstimate(labsToolMicros(100));
