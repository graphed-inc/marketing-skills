import type { AppDatabase } from "@graphed/cloud-sdk";
import { and, desc, eq, getTableColumns, isNull, lte, ne, or, sql } from "drizzle-orm";
import type { z } from "zod";
import { scoreCells } from "./analysis.js";
import { conceptEvidenceLimits } from "./budget.js";
import type { cellInput } from "./inputs.js";
import { adsById } from "./library.js";
import {
  concepts,
  research,
  researchChanges,
  researchCellProjections,
  researchProjections,
  type ResearchSnapshot,
} from "./tables.js";

export async function readResearch(
  db: AppDatabase,
  domain: string,
  runId?: string,
  excludeRunId?: string,
) {
  const [row] = await db
    .select()
    .from(research)
    .where(
      and(
        eq(research.brandDomain, domain),
        runId ? eq(research.runId, runId) : undefined,
        excludeRunId ? ne(research.runId, excludeRunId) : undefined,
      ),
    )
    .orderBy(desc(research.createdAt), desc(research.runId))
    .limit(1);
  return row ?? null;
}

function cellKey(persona: number, need: number) {
  return `${persona}:${need}`;
}

export function matrixCells(snapshot: ResearchSnapshot) {
  const { matrix, voiceTags, adTags } = snapshot;
  const summarize = (tags: ResearchSnapshot["voiceTags"]) => {
    const counts = new Map<string, { items: number; total: number }>();
    for (const tag of tags) {
      const key = cellKey(tag.persona, tag.need);
      const count = counts.get(key) ?? { items: 0, total: 0 };
      count.items++;
      count.total += tag.weight;
      counts.set(key, count);
    }
    return counts;
  };
  const voices = summarize(voiceTags);
  const ads = summarize(adTags);
  return scoreCells(
    matrix.personas.flatMap((_, persona) =>
      matrix.needs.map((_, need) => {
        const key = cellKey(persona, need);
        return {
          persona,
          need,
          voices: voices.get(key)?.items ?? 0,
          weight: voices.get(key)?.total ?? 0,
          ads: ads.get(key)?.items ?? 0,
          strength: ads.get(key)?.total ?? 0,
        };
      }),
    ),
  );
}

function rankedVoices(
  snapshot: ResearchSnapshot,
  persona: number,
  need: number,
) {
  return snapshot.voiceTags
    .filter((tag) => tag.persona === persona && tag.need === need)
    .flatMap(({ index, weight }) => {
      const voice = snapshot.voices[index];
      return voice ? [{ ...voice, id: index, quote: voice.text, weight }] : [];
    })
    .sort((a, b) => b.weight - a.weight || b.score - a.score || a.id - b.id);
}

const matrixVoiceLimit = 8;
const matrixVoiceChars = 280;

function buildMatrix(
  row: typeof research.$inferSelect,
  metrics: ReturnType<typeof matrixCells>,
) {
  const { snapshot } = row;
  const cells = metrics.map((cell) => ({
    ...cell,
    mappedVoices: rankedVoices(snapshot, cell.persona, cell.need)
      .slice(0, matrixVoiceLimit)
      .map(({ id, text, title }) => ({
        id,
        text: text.slice(0, matrixVoiceChars),
        title: title?.slice(0, matrixVoiceChars) ?? null,
      })),
  }));
  const gaps = cells
    .filter(({ voices, score }) => voices >= 2 && score > 0)
    .sort((a, b) => b.score - a.score || b.weight - a.weight);
  return {
    runId: row.runId,
    createdAt: row.createdAt,
    category: snapshot.profile.category,
    ...snapshot.matrix,
    cells,
    gaps,
    voices: snapshot.voices.length,
    adsMapped: new Set(snapshot.adTags.map(({ index }) => index)).size,
    adsSampled: snapshot.adIds.length,
    warnings: snapshot.warnings,
  };
}

export type GapMatrix = ReturnType<typeof buildMatrix>;

function topGaps(matrix: GapMatrix) {
  return matrix.gaps.slice(0, 3).map((cell) => ({
    ...cell,
    runId: matrix.runId,
    personaName: matrix.personas[cell.persona],
    needLabel: matrix.needs[cell.need],
  }));
}

export type TopGaps = ReturnType<typeof topGaps>;

function cellEvidence(
  snapshot: ResearchSnapshot,
  metrics: ReturnType<typeof matrixCells>[number],
) {
  const { persona, need } = metrics;
  const personaName = snapshot.matrix.personas[persona];
  const needLabel = snapshot.matrix.needs[need];
  if (!personaName || !needLabel) return null;
  return {
    persona: personaName,
    need: needLabel,
    metrics,
    quotes: rankedVoices(snapshot, persona, need),
    adMatches: snapshot.adTags
      .filter((tag) => tag.persona === persona && tag.need === need)
      .sort((a, b) => b.weight - a.weight)
      .flatMap(({ index, weight }) => {
        const id = snapshot.adIds[index];
        return id === undefined ? [] : [{ id, weight }];
      }),
  };
}

export type CellEvidence = NonNullable<ReturnType<typeof cellEvidence>>;

const conceptLimit = 30;

function resolveDrafts(
  quotes: CellEvidence["quotes"],
  saved: (typeof concepts.$inferSelect)[],
) {
  const quoteText = new Map(quotes.map(({ id, quote }) => [id, quote]));
  const assessment = saved.find(
    ({ content }) => "supportingQuoteIds" in content,
  )?.content;
  const weakEvidence =
    assessment && "weakEvidence" in assessment
      ? (assessment.weakEvidence ?? null)
      : null;
  const savedWithQuotes = saved
    .filter(({ content }) => content.concepts.length)
    .map(({ content, ...draft }) => ({
      ...draft,
      content: {
        positioning: content.positioning,
        concepts: content.concepts.map((concept) => {
          if ("quoteIds" in concept)
            return {
              ...concept,
              customerWords: concept.quoteIds.flatMap(
                (id) => quoteText.get(id) ?? [],
              ),
            };
          // Older rows stored text. Resolve only exact matches to this cell's voices.
          const { customerWords, ...creative } = concept;
          return {
            ...creative,
            claim: null,
            verify: false,
            customerWords: customerWords.flatMap((wording) => {
              const voice = quotes.find(
                ({ quote }) =>
                  wording === quote ||
                  wording === quote.slice(0, conceptEvidenceLimits.quoteChars),
              );
              return voice ? [voice.quote] : [];
            }),
          };
        }),
      },
    }));
  return { concepts: savedWithQuotes, weakEvidence };
}

export type CellDrafts = ReturnType<typeof resolveDrafts>;

export async function lockResearchProjection(db: AppDatabase, runId: string) {
  await db.execute(sql`select pg_advisory_xact_lock(
    hashtext('ad-spy.research_projections'), hashtext(${runId})
  )`);
}

const latestResearch = (domain: string, runId?: string) =>
  and(
    eq(research.brandDomain, domain),
    runId ? eq(research.runId, runId) : undefined,
  );

/** Whether the run, or one of its cells, changed since it was saved. */
const changedSince = (db: AppDatabase, cell?: z.output<typeof cellInput>) =>
  sql<boolean>`exists (${db
    .select({ id: researchChanges.id })
    .from(researchChanges)
    .where(
      and(
        eq(researchChanges.runId, research.runId),
        or(
          isNull(researchChanges.persona),
          cell &&
            and(
              eq(researchChanges.persona, cell.persona),
              eq(researchChanges.need, cell.need),
            ),
        ),
      ),
    )})`;

const matrixJoin = eq(research.runId, researchProjections.runId);
const latestOrder = [desc(research.createdAt), desc(research.runId)] as const;

async function legacyDrafts(db: AppDatabase, runId: string) {
  const ranked = db
    .select({
      ...getTableColumns(concepts),
      rank: sql<number>`row_number() over (
      partition by ${concepts.persona}, ${concepts.need}
      order by ${concepts.createdAt} desc, ${concepts.runId} desc
    )`.as("rank"),
    })
    .from(concepts)
    .where(eq(concepts.researchRunId, runId))
    .as("ranked_concepts");
  const rows = await db
    .select({
      runId: ranked.runId,
      researchRunId: ranked.researchRunId,
      persona: ranked.persona,
      need: ranked.need,
      createdAt: ranked.createdAt,
      content: ranked.content,
    })
    .from(ranked)
    .where(lte(ranked.rank, conceptLimit))
    .orderBy(ranked.rank);
  const grouped = new Map<string, (typeof concepts.$inferSelect)[]>();
  for (const row of rows) {
    const key = cellKey(row.persona, row.need);
    const group = grouped.get(key) ?? [];
    group.push(row);
    grouped.set(key, group);
  }
  return grouped;
}

export async function writeResearchProjections(
  db: AppDatabase,
  row: typeof research.$inferSelect,
  backfill = false,
) {
  const { runId, snapshot } = row;
  const metrics = matrixCells(snapshot);
  const matrix = buildMatrix(row, metrics);
  const gaps = topGaps(matrix);
  const saved = backfill ? await legacyDrafts(db, runId) : null;
  const cells = metrics.flatMap((metric) => {
    const evidence = cellEvidence(snapshot, metric);
    if (!evidence) return [];
    const { persona, need } = metric;
    const drafts = resolveDrafts(
      evidence.quotes,
      saved?.get(cellKey(persona, need)) ?? [],
    );
    return [{ runId, persona, need, evidence, drafts }];
  });
  if (cells.length)
    await db
      .insert(researchCellProjections)
      .values(cells)
      .onConflictDoNothing();
  await db
    .insert(researchProjections)
    .values({ runId, matrix, topGaps: gaps })
    .onConflictDoNothing();
}

async function backfillResearch(
  db: AppDatabase,
  domain: string,
  runId: string,
) {
  // A parallel read or concept write may already have filled the rows.
  await lockResearchProjection(db, runId);
  const [saved] = await db
    .select({ runId: researchProjections.runId })
    .from(researchProjections)
    .where(eq(researchProjections.runId, runId));
  // Clear recorded changes before reading the sources. A write that commits
  // in between keeps its own record for the next read.
  const changes = await db
    .delete(researchChanges)
    .where(eq(researchChanges.runId, runId))
    .returning({ persona: researchChanges.persona, need: researchChanges.need });
  const cells = new Map<string, { persona: number; need: number }>();
  let rebuild = !saved;
  for (const { persona, need } of changes) {
    if (persona === null || need === null) rebuild = true;
    else cells.set(cellKey(persona, need), { persona, need });
  }
  if (!rebuild) {
    for (const cell of cells.values()) await refreshCellDrafts(db, runId, cell);
    return;
  }
  await db
    .delete(researchCellProjections)
    .where(eq(researchCellProjections.runId, runId));
  await db
    .delete(researchProjections)
    .where(eq(researchProjections.runId, runId));
  const row = await readResearch(db, domain, runId);
  if (row) await writeResearchProjections(db, row, true);
}

export async function gapMatrix(
  db: AppDatabase,
  domain: string,
  runId?: string,
) {
  const read = async (id?: string) => {
    const [row] = await db
      .select({
        runId: research.runId,
        matrix: researchProjections.matrix,
        changed: changedSince(db),
      })
      .from(research)
      .leftJoin(researchProjections, matrixJoin)
      .where(latestResearch(domain, id))
      .orderBy(...latestOrder)
      .limit(1);
    return row;
  };
  const row = await read(runId);
  if (!row || (row.matrix && !row.changed)) return row?.matrix ?? null;
  await backfillResearch(db, domain, row.runId);
  return (await read(row.runId))?.matrix ?? null;
}

export async function readTopGaps(db: AppDatabase, domain: string) {
  const read = async (id?: string) => {
    const [row] = await db
      .select({
        runId: research.runId,
        topGaps: researchProjections.topGaps,
        changed: changedSince(db),
      })
      .from(research)
      .leftJoin(researchProjections, matrixJoin)
      .where(latestResearch(domain, id))
      .orderBy(...latestOrder)
      .limit(1);
    return row;
  };
  const row = await read();
  if (!row || (row.topGaps && !row.changed)) return row?.topGaps ?? [];
  await backfillResearch(db, domain, row.runId);
  return (await read(row.runId))?.topGaps ?? [];
}

export async function refreshCellDrafts(
  db: AppDatabase,
  runId: string,
  { persona, need }: z.output<typeof cellInput>,
) {
  const cell = and(
    eq(researchCellProjections.runId, runId),
    eq(researchCellProjections.persona, persona),
    eq(researchCellProjections.need, need),
  );
  await db
    .delete(researchChanges)
    .where(
      and(
        eq(researchChanges.runId, runId),
        eq(researchChanges.persona, persona),
        eq(researchChanges.need, need),
      ),
    );
  const [row] = await db
    .select({ evidence: researchCellProjections.evidence })
    .from(researchCellProjections)
    .where(cell);
  if (!row) {
    const [source] = await db
      .select()
      .from(research)
      .where(eq(research.runId, runId));
    if (source) await writeResearchProjections(db, source, true);
    return;
  }
  const saved = await db
    .select()
    .from(concepts)
    .where(
      and(
        eq(concepts.researchRunId, runId),
        eq(concepts.persona, persona),
        eq(concepts.need, need),
      ),
    )
    .orderBy(desc(concepts.createdAt), desc(concepts.runId))
    .limit(conceptLimit);
  await db
    .update(researchCellProjections)
    .set({ drafts: resolveDrafts(row.evidence.quotes, saved) })
    .where(cell);
}

export async function cellDetail(
  db: AppDatabase,
  domain: string,
  input: z.output<typeof cellInput>,
) {
  const read = async (id?: string) => {
    const [row] = await db
      .select({
        runId: research.runId,
        projectedRunId: researchProjections.runId,
        evidence: researchCellProjections.evidence,
        drafts: researchCellProjections.drafts,
        changed: changedSince(db, input),
      })
      .from(research)
      .leftJoin(researchProjections, matrixJoin)
      .leftJoin(
        researchCellProjections,
        and(
          eq(research.runId, researchCellProjections.runId),
          eq(researchCellProjections.persona, input.persona),
          eq(researchCellProjections.need, input.need),
        ),
      )
      .where(latestResearch(domain, id))
      .orderBy(...latestOrder)
      .limit(1);
    return row;
  };
  let row = await read(input.runId);
  if (row && (!row.projectedRunId || row.changed)) {
    await backfillResearch(db, domain, row.runId);
    row = await read(row.runId);
  }
  if (!row?.evidence || !row.drafts) return null;
  const { adMatches, ...evidence } = row.evidence;
  const matched = new Map(
    (
      await adsById(
        db,
        adMatches.map(({ id }) => id),
      )
    ).map((ad) => [ad.id, ad]),
  );
  const ads = adMatches.flatMap(({ id, weight }) => {
    const ad = matched.get(id);
    return ad ? [{ ad, weight }] : [];
  });
  return { runId: row.runId, ...evidence, ads, ...row.drafts };
}

export async function conceptContext(
  db: AppDatabase,
  domain: string,
  input: z.output<typeof cellInput>,
) {
  const cell = await cellDetail(db, domain, input);
  if (!cell || cell.quotes.length < 2 || cell.metrics.score <= 0) return null;
  const row = await readResearch(db, domain, cell.runId);
  if (!row) return null;
  const near = row.snapshot.adTags
    .filter(
      ({ persona, need }) => persona === input.persona || need === input.need,
    )
    .sort((a, b) => b.weight - a.weight)
    .flatMap(({ index }) => row.snapshot.adIds[index] ?? []);
  const limits = conceptEvidenceLimits;
  const ids = [...new Set(near)].slice(0, limits.competitors);
  const competitors = (await adsById(db, ids)).map((ad) => ({
    hook:
      (ad.hook ?? ad.headline ?? ad.copy)?.slice(0, limits.hookChars) ?? null,
    angle: ad.angle?.slice(0, limits.phraseChars) ?? null,
    offer: ad.offer?.slice(0, limits.phraseChars) ?? null,
    advertiser: ad.advertiser?.slice(0, limits.advertiserChars) ?? null,
  }));
  return {
    runId: row.runId,
    persona: cell.persona,
    need: cell.need,
    category: row.snapshot.profile.category,
    product: row.snapshot.profile.product,
    alternatives: row.snapshot.profile.alternatives,
    quotes: cell.quotes
      .slice(0, limits.quotes)
      .map(({ id, quote }) => ({ id, text: quote })),
    competitors,
  };
}
