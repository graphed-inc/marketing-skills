import { query } from "@graphed/cloud-sdk";
import { projectInput, type AiSearchContext, type Prompt } from "../inputs.js";
import { readSamples, recentChecks } from "../history.js";
import { citationReport, groupRivalWins } from "../metrics.js";
import { getProject, promptFunnels } from "../projects.js";
import { readSearchImpressions, searchQueryKey } from "../warehouse.js";

type PlanRow = {
  kind: "rival-win" | "competitor-only-domain" | "wrong-fact";
  title: string;
  why: string;
  impact: number;
  evidence: {
    answers: number;
    engines?: number;
    rivals?: number;
    averageBestPosition?: number | null;
    impressions?: number;
    highSeverityAnswers?: number;
  };
  target:
    | {
        section: "prompts";
        query: { run: string; prompt: string; text: string };
      }
    | { section: "citations"; query: { run: string; domain: string } }
    | { section: "facts"; query: { run: string; truth: string } };
};

const funnelWeight = { top: 0.4, middle: 0.7, bottom: 1 };

// Citation domains share the prompt scale: a prompt lost on every engine
// scores 65 without demand data, and a domain needs 11 rival-only answers to
// reach 60. One-off citations are noise, and domains are capped so they
// never push prompt losses out of the plan.
const minDomainAnswers = 2;
const maxDomainRows = 10;
const domainImpact = (answers: number) => Math.min(60, 5 + 5 * answers);

const videoSites = new Set([
  "youtube.com",
  "youtu.be",
  "tiktok.com",
  "vimeo.com",
]);
const socialSites = new Set([
  "reddit.com",
  "quora.com",
  "facebook.com",
  "instagram.com",
  "linkedin.com",
  "x.com",
  "twitter.com",
  "threads.net",
  "pinterest.com",
  "stackexchange.com",
  "stackoverflow.com",
]);
// Public reference and data sources cite evidence; nobody gets listed there.
const referenceSites = new Set([
  "wikipedia.org",
  "wikimedia.org",
  "wikidata.org",
  "openstreetmap.org",
  "qgis.org",
  "archive.org",
  "plos.org",
]);
const domainActions = {
  video: "Get featured by creators on",
  social: "Take part in discussions on",
  editorial: "Get mentioned on",
};

const compactName = (name: string) =>
  name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

const corporateSuffix = /^(?:inc|hq|app|corp|shop|store|group|labs)$/;
function ownedByBrand(label: string, brands: Set<string>) {
  for (const brand of brands) {
    if (
      label === brand ||
      (label.startsWith(brand) && corporateSuffix.test(label.slice(brand.length))) ||
      (brand.startsWith(label) &&
        corporateSuffix.test(brand.slice(label.length)))
    )
      return true;
  }
  return false;
}

function domainKind(domain: string, otherBrands: Set<string>) {
  const host = domain.toLowerCase().replace(/^www\./, "");
  const labels = host.split(".");
  const within = (sites: Set<string>) =>
    labels.some((_, index) => sites.has(labels.slice(index).join(".")));
  if (within(videoSites)) return "video" as const;
  if (within(socialSites)) return "social" as const;
  // Journal hosts such as journals.sagepub.com publish research, not coverage.
  if (
    within(referenceSites) ||
    labels[0] === "journals" ||
    /\.(?:gov|edu|mil|int)(?:\.[a-z]{2})?$|\.(?:ac|gov|edu)\.[a-z]{2}$/.test(
      host,
    )
  )
    return null;
  // An untracked brand's own site: you can't get covered there.
  const name = labels.length > 1 ? labels[labels.length - 2] : labels[0];
  if (name && ownedByBrand(compactName(name), otherBrands)) return null;
  return "editorial" as const;
}
const demandDays = 28;

function promptImpact(
  coverage: number,
  rivals: number,
  position: number | null,
  impressions: number | undefined,
  funnel: Prompt["funnel"] | undefined,
) {
  if (impressions === undefined) return Math.round(65 * coverage);

  const demand = Math.min(1, Math.log10(impressions + 10) / 4);
  // Weight the share of engines lost more heavily when a rival appears first.
  const loss = coverage * (position === null ? 1 : (1 + 1 / position) / 2);
  return Math.round(
    100 *
      (0.35 * demand +
        0.25 * (funnel ? funnelWeight[funnel] : 0.6) +
        0.25 * loss +
        0.15 * Math.min(1, rivals / 3)),
  );
}

type Samples = Awaited<ReturnType<typeof readSamples>>;

function wrongFactRows(samples: Samples, run: string): PlanRow[] {
  const groups = new Map<
    string,
    { answers: number; highSeverityAnswers: number; engines: Set<string> }
  >();
  for (const { engine, facts } of samples) {
    // Analysis already verifies each truth against the project's stored facts.
    const truths = new Map<string, boolean>();
    for (const { truth, severity } of facts)
      truths.set(truth, severity === "high" || truths.get(truth) === true);
    for (const [truth, high] of truths) {
      const group = groups.get(truth) ?? {
        answers: 0,
        highSeverityAnswers: 0,
        engines: new Set<string>(),
      };
      group.answers++;
      if (high) group.highSeverityAnswers++;
      group.engines.add(engine);
      groups.set(truth, group);
    }
  }
  return [...groups].map(([truth, group]) => {
    const { answers, highSeverityAnswers, engines } = group;
    return {
      kind: "wrong-fact",
      title: `Correct answers about “${truth}”`,
      why: `${answers} ${answers === 1 ? "answer" : "answers"} across ${engines.size} ${engines.size === 1 ? "engine" : "engines"} contradict this fact, with ${highSeverityAnswers} flagged as high severity.`,
      impact: Math.min(
        85,
        (highSeverityAnswers ? 55 : 35) +
          Math.round(Math.log2(answers + 1) * 4),
      ),
      evidence: { answers, engines: engines.size, highSeverityAnswers },
      target: { section: "facts", query: { run, truth } },
    };
  });
}

type PlanContext = Pick<AiSearchContext, "settings" | "sql"> & {
  tools: Pick<AiSearchContext["tools"], "warehouse">;
};

export default query(
  { input: projectInput },
  async ({ projectId }, { settings, sql, tools }: PlanContext) => {
    const project = await getProject(sql, settings, projectId);
    const [check] = await recentChecks(sql, {
      projectId,
      limit: 1,
      offset: 0,
      finishedFirst: true,
    });
    const rows: PlanRow[] = [];
    if (!check) return { runId: null, rows };

    const run = check.runId;
    const samples = await readSamples(sql, { projectId, runId: run, days: 30 });
    if (!check.completedAt && !samples.length) return { runId: null, rows };
    const wins = groupRivalWins(project, samples);
    const queryKeys = [
      ...new Set(wins.map(({ promptText }) => searchQueryKey(promptText))),
    ];
    const impressionsByQuery = await readSearchImpressions(
      tools.warehouse,
      project.domain,
      demandDays,
      project.gscSite,
      queryKeys,
    ).catch(() => new Map<string, number>());
    const funnels = new Map(
      impressionsByQuery.size
        ? (
            await promptFunnels(
              sql,
              projectId,
              wins.map(({ promptId }) => promptId),
            )
          ).map(({ id, funnel }) => [id, funnel])
        : [],
    );
    const totalEngines = new Set(samples.map(({ engine }) => engine)).size;
    for (const win of wins) {
      const { promptId, promptText, answers, rivals, bestPositions } = win;
      const impressions = impressionsByQuery.get(searchQueryKey(promptText));
      const engines = bestPositions.size;
      const positions = [...bestPositions.values()].filter(
        (position) => position !== null,
      );
      const averageBestPosition = positions.length
        ? positions.reduce((sum, position) => sum + position, 0) /
          positions.length
        : null;
      const demand =
        impressions === undefined
          ? ""
          : `, and the matching Google query had ${impressions.toLocaleString("en-US")} impressions in ${demandDays} days`;
      rows.push({
        kind: "rival-win",
        title: `Close the visibility gap for “${promptText}”`,
        why: `${rivals.size} tracked ${rivals.size === 1 ? "rival appeared" : "rivals appeared"} without your brand on ${engines} of ${totalEngines} engines${demand}.`,
        impact: promptImpact(
          engines / totalEngines,
          rivals.size,
          averageBestPosition,
          impressions,
          funnels.get(promptId),
        ),
        evidence: {
          answers,
          engines,
          rivals: rivals.size,
          averageBestPosition,
          impressions,
        },
        target: {
          section: "prompts",
          query: { run, prompt: promptId, text: promptText },
        },
      });
    }

    const otherBrands = new Set(
      // Stored JSON is unvalidated; failed reads have no others list.
      samples.flatMap(({ others }) => (others ?? []).map(compactName)),
    );
    const domainRows: PlanRow[] = [];
    for (const { domain, competitorOnly } of citationReport(project, samples)
      .outreach) {
      const kind = domainKind(domain, otherBrands);
      if (!kind || competitorOnly < minDomainAnswers) continue;
      domainRows.push({
        kind: "competitor-only-domain",
        title: `${domainActions[kind]} ${domain}`,
        why: `${competitorOnly} answers cite this domain and name a tracked rival without mentioning your brand.`,
        impact: domainImpact(competitorOnly),
        evidence: { answers: competitorOnly },
        target: { section: "citations", query: { run, domain } },
      });
    }
    rows.push(
      ...domainRows
        .sort((a, b) => b.impact - a.impact || a.title.localeCompare(b.title))
        .slice(0, maxDomainRows),
    );
    rows.push(...wrongFactRows(samples, run));
    return {
      runId: run,
      rows: rows
        .sort((a, b) => b.impact - a.impact || a.title.localeCompare(b.title))
        .slice(0, 25),
    };
  },
);
