import { matchMetaPages } from "./meta-matches.js";
import { deliveryFailureForWarning } from "./tool-error.js";
import type { WarehouseRow, WarehouseValue } from "@graphed/cloud-sdk";
import {
  defaultMaxMetaPages,
  selectedMetaPageIds,
  type Competitor,
  type Platform,
} from "./inputs.js";
import {
  array,
  httpUrl,
  idText,
  integer,
  record,
  string,
} from "./tool-results.js";

const vendor = "scrapecreators:v1";
export const toolIds = {
  metaResolve: `${vendor}/facebook/adLibrary/search/companies`,
  metaAdSearch: `${vendor}/facebook/adLibrary/search/ads`,
  meta: `${vendor}/facebook/adLibrary/company/ads`,
  googleResolve: `${vendor}/google/adLibrary/advertisers/search`,
  google: `${vendor}/google/company/ads`,
  googleDetail: `${vendor}/google/ad`,
  linkedin: `${vendor}/linkedin/ads/search`,
  transcript: `${vendor}/facebook/adLibrary/ad/transcript`,
  reddit: `${vendor}/reddit/search`,
  redditComments: `${vendor}/reddit/post/comments`,
  youtube: `${vendor}/youtube/search`,
  youtubeComments: `${vendor}/youtube/video/comments`,
  exa: "exa:search",
  homepage: "serper:scrape",
} as const;
export type ToolId = (typeof toolIds)[keyof typeof toolIds];
export type ReadTool = (
  id: ToolId,
  input: WarehouseRow,
) => Promise<WarehouseValue>;

type Media = {
  kind: "image" | "video";
  url: string;
  thumbnail: string | null;
  fallbackUrl: string | null;
};
export type Ad = {
  platform: Platform;
  externalId: string;
  advertiser: string | null;
  libraryUrl: string | null;
  active: boolean;
  firstSeenAt?: string | null;
  lastSeenAt?: string | null;
  copy: string | null;
  headline: string | null;
  cta: string | null;
  landingUrl: string | null;
  mediaType: string;
  media: Media[];
  impressions: { min: number | null; max: number | null } | null;
  transcript: string | null;
  raw: WarehouseValue;
};

function image(value: WarehouseValue | undefined): Media[] {
  const url = httpUrl(value);
  return url
    ? [{ kind: "image", url, thumbnail: null, fallbackUrl: null }]
    : [];
}

function video(
  url: string,
  thumbnail: WarehouseValue | undefined,
  fallbackUrl: string | null = null,
): Media {
  return { kind: "video", url, thumbnail: httpUrl(thumbnail), fallbackUrl };
}

function date(value: WarehouseValue | undefined) {
  if (typeof value === "number") return value < 1e12 ? value * 1000 : value;
  return typeof value === "string" ? Date.parse(value) : NaN;
}

function recent(value: WarehouseValue | undefined, now: number) {
  return now - date(value) < 3 * 86_400_000;
}

function shownDate(value: WarehouseValue | undefined) {
  const time = new Date(date(value));
  return Number.isFinite(time.getTime()) ? time.toISOString() : null;
}

function exactText(value: WarehouseValue | undefined) {
  const text = string(value);
  return text && !/^\{\{.*\}\}$/.test(text) ? text : null;
}

function transcriptText(value: WarehouseValue | undefined): string | null {
  const text = string(value);
  if (text) return text.slice(0, 20_000);
  const snippets = array(value).map(
    (entry) => string(record(entry).text) ?? string(entry),
  );
  return snippets.filter(Boolean).join(" ").slice(0, 20_000) || null;
}

export function normalizeMeta(value: WarehouseValue): Ad {
  const row = record(value);
  const snapshot = record(row.snapshot);
  const cards = array(snapshot.cards).map(record);
  const first = cards[0] ?? {};
  const media = [
    ...array(snapshot.videos).map(record),
    ...array(snapshot.images).map(record),
    ...cards,
  ].flatMap((item) => {
    const sd = httpUrl(item.video_sd_url);
    const clip = httpUrl(item.video_hd_url) ?? sd;
    return clip
      ? [video(clip, item.video_preview_image_url, sd)]
      : image(item.original_image_url ?? item.resized_image_url);
  });
  const format = string(snapshot.display_format)?.toLowerCase();
  let mediaType = format ?? "image";
  if (format === "dco" || format === "dpa" || !format) {
    mediaType = media.some(({ kind }) => kind === "video")
      ? "video"
      : media.length > 1
        ? "carousel"
        : "image";
  } else if (cards.length > 1) mediaType = "carousel";
  const externalId = idText(row.ad_archive_id) ?? "";
  return {
    platform: "meta",
    externalId,
    advertiser: string(row.page_name) ?? string(snapshot.page_name),
    libraryUrl:
      httpUrl(row.url) ??
      (externalId
        ? `https://www.facebook.com/ads/library/?id=${encodeURIComponent(externalId)}`
        : null),
    active: row.is_active !== false,
    copy: exactText(record(snapshot.body).text) ?? string(first.body),
    headline: exactText(snapshot.title) ?? string(first.title),
    cta: string(snapshot.cta_text) ?? string(first.cta_text),
    landingUrl: httpUrl(snapshot.link_url) ?? httpUrl(first.link_url),
    mediaType,
    media: media.slice(0, 10),
    impressions: null,
    transcript: transcriptText(row.transcript ?? snapshot.transcript),
    raw: value,
  };
}

export function normalizeGoogle(
  item: WarehouseValue,
  detail: WarehouseValue = null,
  now = Date.now(),
): Ad {
  const row = record(item);
  const enriched = record(detail);
  const variations = array(enriched.variations)
    .map(record)
    .filter((entry) => Object.keys(entry).length);
  const chosen =
    variations.find((entry) => httpUrl(entry.youtubeUrl)) ??
    variations.find((entry) => string(entry.headline)) ??
    variations[0] ??
    {};
  const textVariation =
    variations.find(
      (entry) => string(entry.headline) || string(entry.description),
    ) ?? {};
  const youtube = variations
    .map((entry) => httpUrl(entry.youtubeUrl))
    .find(Boolean);
  const youtubeId = youtube?.match(/[?&]v=([\w-]{6,})/)?.[1];
  const picture =
    httpUrl(row.imageUrl) ??
    variations
      .map((entry) => httpUrl(entry.imageUrl ?? entry.image))
      .find(Boolean);
  const range = record(enriched.overallImpressions);
  const listedRange = record(row.overallImpressions);
  const min = integer(range.min) ?? integer(listedRange.min);
  const max = integer(range.max) ?? integer(listedRange.max);
  const firstSeenAt = shownDate(enriched.firstShown) ?? shownDate(row.firstShown);
  const lastSeenAt = shownDate(enriched.lastShown) ?? shownDate(row.lastShown);
  return {
    platform: "google",
    externalId: idText(row.creativeId) ?? "",
    advertiser: string(row.advertiserName) ?? string(enriched.advertiserName),
    libraryUrl: httpUrl(row.adUrl) ?? httpUrl(enriched.url),
    active: recent(lastSeenAt, now),
    firstSeenAt,
    lastSeenAt,
    copy:
      string(chosen.description) ??
      string(chosen.allText) ??
      string(textVariation.description) ??
      string(textVariation.allText) ??
      string(enriched.description) ??
      string(enriched.allText) ??
      string(row.description) ??
      string(row.allText),
    headline:
      string(chosen.headline) ??
      string(textVariation.headline) ??
      string(enriched.headline) ??
      string(row.headline),
    cta:
      string(chosen.callToAction) ??
      variations.map((entry) => string(entry.callToAction)).find(Boolean) ??
      string(enriched.callToAction) ??
      string(row.callToAction),
    landingUrl:
      httpUrl(chosen.destinationUrl) ??
      variations.map((entry) => httpUrl(entry.destinationUrl)).find(Boolean) ??
      httpUrl(enriched.destinationUrl) ??
      httpUrl(row.destinationUrl),
    mediaType:
      string(row.format ?? enriched.format)?.toLowerCase() ??
      (youtube ? "video" : "text"),
    media: [
      ...(youtube
        ? [
            video(
              youtube,
              youtubeId
                ? `https://i.ytimg.com/vi/${youtubeId}/hqdefault.jpg`
                : null,
            ),
          ]
        : []),
      ...image(picture),
    ],
    impressions: min === null && max === null ? null : { min, max },
    transcript: transcriptText(
      chosen.transcript ?? enriched.transcript ?? row.transcript,
    ),
    raw: detail === null ? { item } : { item, detail },
  };
}

export function normalizeLinkedIn(value: WarehouseValue, now = Date.now()): Ad {
  const row = record(value);
  const variants = array(row.videoSources)
    .map(record)
    .flatMap((entry) => {
      const url = httpUrl(entry.src);
      return url ? [{ url, bitrate: integer(entry.bitrate) ?? 0 }] : [];
    })
    .sort((a, b) => b.bitrate - a.bitrate);
  const clip = variants[0]?.url ?? httpUrl(row.video);
  const thumbnail = array(row.thumbnailSources)[0];
  const carousel = array(row.carouselImages);
  const images = array(row.imageSources).flatMap(image);
  const media = [
    ...(clip
      ? [video(clip, thumbnail, variants.at(-1)?.url)]
      : image(thumbnail ?? (images.length ? null : row.image))),
    ...images,
    ...carousel.flatMap((entry) => {
      const card = record(entry);
      return image(card.url ?? card.src ?? card.image ?? entry);
    }),
  ];
  const type = string(row.adType)?.toLowerCase() ?? "";
  return {
    platform: "linkedin",
    externalId: idText(row.id) ?? "",
    advertiser: string(row.advertiser),
    libraryUrl: httpUrl(row.url),
    active: !row.endDate || recent(row.endDate, now),
    copy: string(row.description),
    headline: string(row.headline),
    cta: string(row.cta),
    landingUrl: httpUrl(row.destinationUrl) ?? httpUrl(row.landingPage),
    mediaType:
      clip || type.includes("video")
        ? "video"
        : carousel.length > 1 || type.includes("carousel")
          ? "carousel"
          : /text|message|conversation/.test(type)
            ? "text"
            : "image",
    media: media.slice(0, 10),
    impressions: null,
    transcript: transcriptText(row.transcript),
    raw: value,
  };
}

function listingInput(
  platform: Platform,
  competitor: Competitor,
  cursor: string | null,
  pageId: string | null,
): WarehouseRow {
  if (platform === "meta")
    return {
      pageId,
      status: "ACTIVE",
      trim: false,
      ...(cursor ? { cursor } : {}),
    };
  if (platform === "google")
    return {
      ...(competitor.googleAdvertiserId
        ? { advertiser_id: competitor.googleAdvertiserId }
        : { domain: competitor.domain }),
      ...(cursor ? { cursor } : {}),
    };
  return {
    company: competitor.linkedinCompany ?? competitor.name,
    ...(cursor ? { paginationToken: cursor } : {}),
  };
}

export class DailyLimitError extends Error {
  constructor() {
    super("The daily credit limit has been reached");
  }
}

export async function listAds(
  platform: Platform,
  competitor: Competitor,
  known: ReadonlySet<string>,
  options: {
    cap: number;
    maxMetaPages?: number;
    transcripts: boolean;
    now?: number;
  },
  read: ReadTool,
) {
  const fresh: Ad[] = [];
  const seen = new Map<string, Pick<Ad, "externalId" | "active" | "lastSeenAt">>();
  const warnings: string[] = [];
  let partial = false;
  const maxMetaPages = options.maxMetaPages ?? defaultMaxMetaPages;
  let observed = false;
  let budgetStopped = false;
  const accounts = platform === "meta" ? selectedMetaPageIds(competitor) : [null];
  if (!accounts.length)
    return {
      fresh,
      seen: [],
      inactive: [],
      complete: false,
      partial,
      observed,
      budgetStopped,
      warnings: ["Choose a Meta page ID"],
    };

  let completedAccounts = 0;
  for (const pageId of accounts) {
    let cursor: string | null = null;
    const cursors = new Set<string>();
    const startOfAccount = fresh.length;
    for (let page = 1; ; page++) {
      try {
        const body = record(
          await read(
            toolIds[platform],
            listingInput(platform, competitor, cursor, pageId),
          ),
        );
        const items = platform === "meta" ? body.results : body.ads;
        if (!Array.isArray(items) || body.success === false) {
          warnings.push("Invalid ad listing response");
          break;
        }
        const ads = items.map((item) => {
          if (platform === "meta") return normalizeMeta(item);
          if (platform === "google")
            return normalizeGoogle(item, null, options.now);
          return normalizeLinkedIn(item, options.now);
        });
        let newOnPage = false;
        for (const ad of ads) {
          if (!ad.externalId || seen.has(ad.externalId)) continue;
          const { externalId, active, lastSeenAt } = ad;
          seen.set(externalId, { externalId, active, lastSeenAt });
          if (known.has(ad.externalId)) continue;
          newOnPage = true;
          if (fresh.length - startOfAccount < options.cap) fresh.push(ad);
        }
        if (ads.some(({ externalId }) => !externalId)) {
          warnings.push("Some listing rows were missing ad IDs");
          break;
        }
        observed = true;
        cursor = idText(
          platform === "linkedin" ? body.paginationToken : body.cursor,
        );
        if ((platform === "linkedin" && body.isLastPage === true) || !cursor) {
          completedAccounts++;
          break;
        }
        if (platform === "meta" && page >= maxMetaPages) {
          partial = true;
          break;
        }
        if (platform !== "meta" && (!newOnPage || fresh.length >= options.cap))
          break;
        if (cursors.has(cursor)) {
          warnings.push("Ad library repeated a pagination cursor");
          break;
        }
        cursors.add(cursor);
      } catch (error) {
        budgetStopped = error instanceof DailyLimitError;
        warnings.push(
          error instanceof Error ? error.message : "Ad listing failed",
        );
        break;
      }
    }
    if (budgetStopped) break;
  }
  const complete = completedAccounts === accounts.length;

  if (!budgetStopped) {
    for (const [index, ad] of fresh.entries()) {
      try {
        if (platform === "google" && ad.libraryUrl) {
          const detail = await read(toolIds.googleDetail, {
            url: ad.libraryUrl,
          });
          fresh[index] = normalizeGoogle(
            record(ad.raw).item ?? null,
            detail,
            options.now,
          );
        } else if (
          platform === "meta" &&
          options.transcripts &&
          (ad.mediaType === "video" ||
            ad.media.some(({ kind }) => kind === "video")) &&
          !ad.transcript
        ) {
          const output = await read(toolIds.transcript, { id: ad.externalId });
          const data = record(output);
          ad.transcript = transcriptText(
            data.transcript ?? data.text ?? output,
          );
          ad.raw = { listing: ad.raw, transcript: output };
        }
      } catch (error) {
        if (error instanceof DailyLimitError) {
          budgetStopped = true;
          warnings.push(error.message);
          break;
        }
        const tool =
          platform === "google" ? toolIds.googleDetail : toolIds.transcript;
        const delivery =
          typeof error === "object"
            ? deliveryFailureForWarning(error, tool)
            : undefined;
        warnings.push(
          delivery ?? `Creative enrichment failed for ${ad.externalId}`,
        );
      }
    }
  }

  return {
    fresh,
    seen: [...seen.values()].filter(({ externalId }) => known.has(externalId)),
    inactive:
      platform === "meta" && complete
        ? [...known].filter((id) => !seen.has(id))
        : [],
    complete,
    partial,
    observed,
    budgetStopped,
    warnings,
  };
}

export async function resolveCompetitors(
  competitors: Competitor[],
  read: ReadTool,
) {
  const result = [];
  for (const competitor of competitors) {
    const errors: string[] = [];
    const find = async (tool: ToolId) => {
      try {
        const result = record(await read(tool, {
          query: competitor.name,
          ...(tool === toolIds.metaAdSearch ? { trim: false, status: "ACTIVE" } : {}),
        }));
        if (result.success === false)
          throw new Error(string(result.message) ?? "Lookup failed");
        return result;
      } catch (error) {
        if (error instanceof DailyLimitError) throw error;
        errors.push(
          `${tool}: ${error instanceof Error ? error.message : "Lookup failed"}`,
        );
        return {};
      }
    };
    const meta = await find(toolIds.metaResolve);
    const metaAds = await find(toolIds.metaAdSearch);
    const google = await find(toolIds.googleResolve);
    const candidates = (items: WarehouseValue | undefined, key: string) =>
      array(items)
        .map(record)
        .flatMap((item) => {
          const id = idText(item[key]);
          const name = string(item.name);
          return id && name
            ? [
                {
                  id,
                  name,
                  logo: httpUrl(item.image_uri),
                  region: string(item.region),
                  category: string(item.category),
                  ads: idText(item.number_of_ads_estimate),
                  likes: integer(item.likes),
                  verified: item.verification === "BLUE_VERIFIED",
                },
              ]
            : [];
        });
    const advertiserAds = array(metaAds.results).flatMap((item) => {
      const row = record(item);
      const snapshot = record(row.snapshot);
      const cards = array(snapshot.cards).map(record);
      const id = idText(row.page_id) ?? idText(snapshot.page_id);
      const name = string(row.page_name) ?? string(snapshot.page_name);
      if (!id || !name) return [];
      return [{
        id,
        name,
        urls: [snapshot, ...cards].flatMap((entry) => httpUrl(entry.link_url) ?? []),
        copy: [record(snapshot.body).text, snapshot.title, ...cards.flatMap(({ body, title }) => [body, title])]
          .flatMap((value) => exactText(value) ?? []),
      }];
    });
    const matches = matchMetaPages(competitor, candidates(meta.searchResults, "page_id"), advertiserAds);
    const metaAdvertisers = matches.advertiserPages.slice(0, 8);
    const exactAdvertiserIds = metaAdvertisers
      .filter(({ exactDomain }) => exactDomain)
      .map(({ id }) => id);
    const defaults = competitor.metaPageIds === undefined && !competitor.metaPageId
      ? {
          ...(matches.defaultPageId ? { metaPageId: matches.defaultPageId } : {}),
          ...(exactAdvertiserIds.length ? { metaPageIds: exactAdvertiserIds } : {}),
        }
      : {};
    result.push({
      competitor: { ...competitor, ...defaults },
      meta: matches.candidates.slice(0, 8),
      metaAdvertisers,
      google: candidates(google.advertisers, "advertiser_id").slice(0, 8),
      googleDomains: array(google.websites)
        .map((item) => string(record(item).domain))
        .filter((value): value is string => Boolean(value))
        .slice(0, 6),
      linkedinCompany: competitor.linkedinCompany ?? competitor.name,
      errors,
    });
  }
  return { candidates: result };
}
