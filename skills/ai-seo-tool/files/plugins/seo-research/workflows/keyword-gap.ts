import { FatalError } from "workflow";
import { progress } from "@graphed/cloud-sdk";
import type { gapInput } from "../inputs.js";
import type { z } from "zod";
import { readProject } from "./settings.js";
import { cachedToolCall } from "./paid-tools.js";
import { saveReport } from "./storage.js";
import { keywordGap, opportunityScore } from "../gap.js";
import { rankedKeywords } from "../keywords.js";
import { configuredMarket, selectCompetitors } from "../market.js";
import { checkSerp } from "../serp.js";
import { researchTools } from "../tool-results.js";
import { readOwnRankedKeywords } from "./ranked-cache.js";
import { reconcileBilling } from "./reconcile-billing.js";

export async function runKeywordGap(request: z.output<typeof gapInput>) {
  "use workflow";
  try {
    return await collectKeywordGap(request);
  } finally {
    await reconcileBilling();
  }
}

export async function collectKeywordGap(
  request: z.output<typeof gapInput>,
  firstResearch = false,
) {
  const settings = await readProject(request.projectId);
  let competitors: string[];
  try {
    competitors = selectCompetitors(settings, request.competitors);
  } catch (error) {
    throw new FatalError(
      error instanceof Error ? error.message : "Invalid competitor selection",
    );
  }
  const input = {
    ...request,
    ...configuredMarket(request, settings),
    domain: settings.domain,
    competitors,
  };
  const research = researchTools((tool, params) =>
    cachedToolCall(request.projectId, tool, params),
  );
  const { domain, minVolume, barrierTop } = input;
  await progress({ message: "Reading ranked keywords" });
  const ownSamples = firstResearch ? 1 : 2;
  const [own, ...rivals] = await Promise.all([
    readOwnRankedKeywords(domain, input, minVolume, ownSamples).then((cached) =>
      rankedKeywords(research, domain, input, ownSamples, minVolume, cached),
    ),
    ...competitors.map(async (domain) => ({
      domain,
      ...(await rankedKeywords(research, domain, input, 1, minVolume)),
    })),
  ]);
  const candidates = keywordGap(domain, own.keywords, rivals, minVolume);
  const shortlist = [];
  const fitWords = new Set(
    (settings.about.toLowerCase().match(/[a-z]{4,}/g) ?? []).filter(
      (word) =>
        ![
          "with",
          "from",
          "that",
          "their",
          "this",
          "they",
          "sells",
          "serves",
        ].includes(word),
    ),
  );
  const matchingWords = (keyword: string) =>
    [...new Set(keyword.match(/[a-z]{4,}/g) ?? [])].filter((word) =>
      fitWords.has(word),
    );
  const prioritized = firstResearch
    ? [...candidates].sort(
        (a, b) =>
          matchingWords(b.keyword).length - matchingWords(a.keyword).length ||
          b.score - a.score,
      )
    : candidates;
  for (const [index, candidate] of prioritized
    .slice(0, firstResearch ? Math.max(5, barrierTop) : 20)
    .entries()) {
    if (firstResearch && index < barrierTop)
      await progress({
        message: "Checking page-one referring domains",
        checked: index + 1,
        total: Math.min(barrierTop, prioritized.length),
      });
    const barrier =
      index < barrierTop
        ? ((
            await research.attempt(
              "page-one referring domains",
              { keyword: candidate.keyword },
              () =>
                checkSerp(research, { ...input, keyword: candidate.keyword }),
            )
          )?.barrier ?? null)
        : null;
    const score =
      barrier?.minimum != null
        ? opportunityScore(
            candidate.volume ?? 0,
            candidate.intent,
            candidate.aio,
            Object.keys(candidate.competitors).length,
            barrier.minimum / 5,
          )
        : candidate.score;
    const matches = firstResearch ? matchingWords(candidate.keyword) : [];
    const fit = matches.length
      ? `Matches your business description (${matches.join(", ")}).`
      : `Ranks for ${Object.keys(candidate.competitors).join(", ")}. Check relevance to your offer.`;
    shortlist.push({
      ...candidate,
      barrier,
      score,
      ...(firstResearch ? { fit } : {}),
    });
  }
  shortlist.sort(
    (a, b) => b.score - a.score || a.keyword.localeCompare(b.keyword),
  );
  research.requireResults(own.keywords.length > 0);
  return saveReport("keyword-gap", input, {
    domain,
    competitors,
    sampledKeywords: Object.fromEntries([
      [domain, own.keywords.length],
      ...rivals.map((rival) => [rival.domain, rival.keywords.length]),
    ]),
    candidates: candidates.length,
    missing: candidates.filter((row) => row.gap === "missing").length,
    weak: candidates.filter((row) => row.gap === "weak").length,
    shortlist,
    ...(research.warnings.length ? { warnings: research.warnings } : {}),
    usage: research.usage,
  });
}
