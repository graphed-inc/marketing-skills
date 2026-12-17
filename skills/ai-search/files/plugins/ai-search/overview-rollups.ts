import { availableEngines, engineConfigs } from "./engines.js";
import type { Engine, Project } from "./inputs.js";
import { percent, trackedEntities } from "./metrics.js";
import type { AnswerData } from "./tables.js";

export type OverviewAnswer = Pick<AnswerData, "ok" | "mentions" | "sources"> & {
  branded: boolean;
  factFlags: number;
  capturedAt: string;
  promptId: string;
  promptText: string;
};

type MentionCounts = { count: number; positions: number; firstPicks: number };
type RivalPrompt = {
  promptId: string;
  promptText: string;
  capturedAt: string;
  keys: string[];
};
export type OverviewCounts = {
  answers: number;
  factFlags: number;
  eligible: number;
  mentions: Record<string, MentionCounts>;
  cited: Record<string, number>;
  rivals: RivalPrompt[];
};
export type OverviewSlice = { capturedAt: string; counts: OverviewCounts };
export type OverviewRollup = {
  runId: string;
  engine: Engine;
  capturedAt: string;
  tieRank: number;
  counts: OverviewCounts;
};

// Keep historical mention keys and citation domains independent of project
// settings so an edited brand or rival list can use the same stored counts.
export function countOverview(answers: OverviewAnswer[]): OverviewCounts {
  const mentions = new Map<string, MentionCounts>();
  const cited = new Map<string, number>();
  const rivals: RivalPrompt[] = [];
  let answered = 0;
  let factFlags = 0;
  let eligible = 0;
  for (const answer of answers) {
    factFlags += answer.factFlags;
    if (!answer.ok) continue;
    answered++;
    if (answer.branded) continue;
    eligible++;
    for (const { key, position, firstPick } of answer.mentions) {
      const counts = mentions.get(key) ?? {
        count: 0,
        positions: 0,
        firstPicks: 0,
      };
      counts.count++;
      counts.positions += position;
      counts.firstPicks += Number(firstPick === true);
      mentions.set(key, counts);
    }
    const keys = [...new Set(answer.mentions.map(({ key }) => key))];
    if (keys.length && !keys.includes("me")) {
      const { promptId, promptText, capturedAt } = answer;
      rivals.push({ promptId, promptText, capturedAt, keys });
    }
    // Each source also counts for its parent domains. Deduplicate within the
    // answer so two sources on sibling hosts count as one citation for a parent.
    const domains = new Set<string>();
    for (const { domain } of answer.sources) {
      const labels = domain.split(".");
      for (let index = 0; index < labels.length - 1; index++)
        domains.add(labels.slice(index).join("."));
    }
    for (const domain of domains)
      cited.set(domain, (cited.get(domain) ?? 0) + 1);
  }
  return {
    answers: answered,
    factFlags,
    eligible,
    mentions: Object.fromEntries(mentions),
    cited: Object.fromEntries(cited),
    rivals,
  };
}

function scoreRollups(project: Project, rows: OverviewRollup[]) {
  const entities = trackedEntities(project);
  const answers = rows.reduce((sum, row) => sum + row.counts.eligible, 0);
  const scores = entities.map((entity) => {
    let mentions = 0;
    let positions = 0;
    let firstPicks = 0;
    let cited = 0;
    for (const { counts } of rows) {
      const item = counts.mentions[entity.key];
      mentions += item?.count ?? 0;
      positions += item?.positions ?? 0;
      firstPicks += item?.firstPicks ?? 0;
      cited += counts.cited[entity.domain] ?? 0;
    }
    return {
      ...entity,
      answers,
      mentions,
      visibility: percent(mentions, answers),
      position: mentions ? Math.round((10 * positions) / mentions) / 10 : null,
      cited: percent(cited, answers),
      firstPicks,
    };
  });
  const total = scores.reduce((sum, row) => sum + row.mentions, 0);
  return scores.map((row) => ({ ...row, sov: percent(row.mentions, total) }));
}

function rivalWins(project: Project, rows: OverviewRollup[]) {
  const rivals = new Set(project.competitors.map(({ domain }) => domain));
  const prompts = new Map<
    string,
    {
      promptId: string;
      promptText: string;
      answers: number;
      capturedAt: string;
      tieRank: number;
    }
  >();
  for (const { counts, tieRank } of rows) {
    for (const { keys, promptId, promptText, capturedAt } of counts.rivals) {
      if (!keys.some((key) => rivals.has(key))) continue;
      const previous = prompts.get(promptId);
      const latest =
        !previous ||
        capturedAt > previous.capturedAt ||
        (capturedAt === previous.capturedAt && tieRank < previous.tieRank);
      const answers = (previous?.answers ?? 0) + 1;
      prompts.set(
        promptId,
        latest
          ? { promptId, promptText, capturedAt, tieRank, answers }
          : { ...previous, answers },
      );
    }
  }
  return [...prompts.values()]
    .sort(
      (a, b) => b.answers - a.answers || a.promptId.localeCompare(b.promptId),
    )
    .slice(0, 10)
    .map(({ promptId, promptText, answers }) => ({
      promptId,
      promptText,
      answers,
    }));
}

export function overviewFromRollups(
  project: Project,
  days: number,
  engineFilter: Engine | undefined,
  rows: OverviewRollup[],
) {
  const groups = new Map<string, OverviewRollup[]>();
  for (const row of rows) {
    const group = groups.get(row.runId) ?? [];
    group.push(row);
    groups.set(row.runId, group);
  }
  const enginesFor = (rows: OverviewRollup[]) =>
    [
      ...new Set([
        ...availableEngines(project.engines),
        ...rows.map(({ engine }) => engine),
      ]),
    ]
      .filter((engine) => !engineFilter || engine === engineFilter)
      .map((engine) => ({
        engine,
        name: engineConfigs[engine].name,
        brands: scoreRollups(
          project,
          rows.filter((row) => row.engine === engine),
        ),
      }));
  return {
    days,
    projectId: project.id,
    answers: rows.reduce((sum, row) => sum + row.counts.answers, 0),
    factFlags: rows.reduce((sum, row) => sum + row.counts.factFlags, 0),
    rivalWins: rivalWins(project, rows),
    brands: scoreRollups(project, rows),
    engines: enginesFor(rows),
    trend: [...groups].reverse().map(([runId, run]) => ({
      runId,
      capturedAt: run[0] ? new Date(run[0].capturedAt).toISOString() : null,
      brands: scoreRollups(project, run),
      engines: enginesFor(run),
    })),
  };
}
