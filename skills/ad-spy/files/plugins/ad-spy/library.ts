import type { AppDatabase } from "@graphed/cloud-sdk";
import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  ilike,
  inArray,
  isNull,
  or,
  sql,
} from "drizzle-orm";
import { z } from "zod";
import { hookType, type AdTags } from "./analysis.js";
import {
  identifier,
  label,
  pageFields,
  platform,
  type Competitor,
  type Platform,
} from "./inputs.js";
import type { listAds } from "./sources.js";
import { ads } from "./tables.js";

const {
  raw: rawColumn,
  transcript: transcriptColumn,
  ...summaryColumns
} = getTableColumns(ads);

export const libraryInput = z.strictObject({
  competitor: identifier.optional(),
  platform: platform.optional(),
  active: z.boolean().optional(),
  hookType: hookType.optional(),
  angle: label.optional(),
  search: z.string().trim().max(300).optional(),
  ...pageFields,
});

export async function library(
  db: AppDatabase,
  input: z.output<typeof libraryInput>,
) {
  const search = input.search
    ? `%${input.search.replace(/[\\%_]/g, "\\$&")}%`
    : null;
  const where = and(
    input.competitor ? eq(ads.competitor, input.competitor) : undefined,
    input.platform ? eq(ads.platform, input.platform) : undefined,
    input.active === undefined ? undefined : eq(ads.active, input.active),
    input.hookType ? eq(ads.hookType, input.hookType) : undefined,
    input.angle ? eq(ads.angle, input.angle) : undefined,
    search
      ? or(
          ...[
            ads.advertiser,
            ads.copy,
            ads.headline,
            ads.hook,
            ads.angle,
            ads.offer,
            ads.audience,
            transcriptColumn,
          ].map((column) => ilike(column, search)),
          sql`array_to_string(${ads.tags}, ' ') ILIKE ${search}`,
        )
      : undefined,
  );
  const rows = await db
    .select(summaryColumns)
    .from(ads)
    .where(where)
    .orderBy(desc(ads.firstSeenAt), asc(ads.id))
    .limit(input.limit + 1)
    .offset(input.offset);
  const [total] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(ads)
    .where(where);
  return {
    ads: rows.slice(0, input.limit),
    total: total?.count ?? 0,
    nextOffset: rows.length > input.limit ? input.offset + input.limit : null,
  };
}

export async function adDetail(db: AppDatabase, id: string) {
  const [ad] = await db
    .select({ ...summaryColumns, raw: rawColumn, transcript: transcriptColumn })
    .from(ads)
    .where(eq(ads.id, id));
  return ad ?? null;
}

export async function adsById(db: AppDatabase, ids: string[]) {
  return ids.length
    ? db.select(summaryColumns).from(ads).where(inArray(ads.id, ids))
    : [];
}

export async function knownIds(
  db: AppDatabase,
  competitor: string,
  platform: Platform,
) {
  const rows = await db
    .select({ id: ads.externalId })
    .from(ads)
    .where(and(eq(ads.competitor, competitor), eq(ads.platform, platform)));
  return rows.map(({ id }) => id);
}

export function adId(
  competitor: string,
  platform: Platform,
  externalId: string,
) {
  return `${platform}:${competitor}:${externalId}`;
}

export async function saveListing(
  db: AppDatabase,
  competitor: Competitor,
  platform: Platform,
  listing: Awaited<ReturnType<typeof listAds>>,
) {
  const now = new Date().toISOString();
  if (listing.fresh.length) {
    await db
      .insert(ads)
      .values(
        listing.fresh.map((ad) => ({
          ...ad,
          id: adId(competitor.domain, platform, ad.externalId),
          competitor: competitor.domain,
          advertiser: ad.advertiser ?? competitor.name,
          firstSeenAt: ad.firstSeenAt ?? now,
          lastSeenAt: ad.lastSeenAt ?? now,
        })),
      )
      .onConflictDoNothing();
  }
  const preserveActive = platform === "meta" && !listing.complete;
  for (const active of [true, false]) {
    const seen = listing.seen.filter((ad) => ad.active === active);
    if (!seen.length) continue;
    const shownDates = seen.flatMap(({ externalId, lastSeenAt }) =>
      lastSeenAt ? [sql`when ${externalId} then ${lastSeenAt}::timestamptz`] : [],
    );
    const lastSeenAt = platform !== "google"
      ? now
      : shownDates.length
        ? sql`case ${ads.externalId} ${sql.join(shownDates, sql` `)} else ${ads.lastSeenAt} end`
        : undefined;
    await db
      .update(ads)
      .set({ ...(preserveActive ? {} : { active }), lastSeenAt })
      .where(
        and(
          eq(ads.competitor, competitor.domain),
          eq(ads.platform, platform),
          inArray(ads.externalId, seen.map(({ externalId }) => externalId)),
        ),
      );
  }
  if (listing.inactive.length)
    await db
      .update(ads)
      .set({ active: false })
      .where(
        and(
          eq(ads.competitor, competitor.domain),
          eq(ads.platform, "meta"),
          inArray(ads.externalId, listing.inactive),
        ),
      );
}

export async function selectForTag(
  db: AppDatabase,
  ids: string[],
  limit: number,
) {
  return db
    .select({
      id: ads.id,
      headline: ads.headline,
      copy: ads.copy,
      cta: ads.cta,
      landingUrl: ads.landingUrl,
      mediaType: ads.mediaType,
      transcript: ads.transcript,
    })
    .from(ads)
    .where(
      and(
        ids.length ? inArray(ads.id, ids) : undefined,
        isNull(ads.taggedAt),
      ),
    )
    .orderBy(desc(ads.firstSeenAt), asc(ads.id))
    .limit(limit);
}

export async function saveTags(
  db: AppDatabase,
  items: { id: string; tags: AdTags }[],
) {
  const taggedAt = new Date().toISOString();
  for (const { id, tags } of items)
    await db
      .update(ads)
      .set({ ...tags, taggedAt })
      .where(eq(ads.id, id));
}
