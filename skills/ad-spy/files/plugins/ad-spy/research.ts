import type { WarehouseValue } from "@graphed/cloud-sdk";
import { z } from "zod";
import { maxVoices, redditQueries, youtubeQueries } from "./budget.js";
import {
  DailyLimitError,
  type ReadTool,
  type ToolId,
  toolIds,
} from "./sources.js";
import { deliveryFailureForWarning } from "./tool-error.js";
import { array, httpUrl, integer, record, string } from "./tool-results.js";
import {
  distinctLabels,
  keepValid,
  modelList,
  modelObject,
  validateReply,
  repairable,
} from "./model-contract.js";

const topic = z.string().trim().min(1).max(120);
export const productDescriptionLimit = 400;
const productDescription = z.string().trim().min(1).max(productDescriptionLimit);
const storedProfile = z.object({
  category: topic,
  product: productDescription.optional(),
  alternatives: z.array(topic).max(4).optional(),
  personas: z.array(topic).max(6),
  redditQueries: z.array(topic).max(redditQueries),
  youtubeQueries: z.array(topic).max(youtubeQueries),
  exaQuery: topic.optional(),
});

export function profileModelSchema(exa = false) {
  const strict = z.strictObject({
    ...storedProfile.shape,
    product: productDescription.nullable(),
    alternatives: storedProfile.shape.alternatives.unwrap().nullable(),
    exaQuery: topic.nullable(),
    personas: storedProfile.shape.personas
      .min(1)
      .refine(distinctLabels, "Use distinct personas"),
    redditQueries: storedProfile.shape.redditQueries
      .min(1)
      .refine(distinctLabels, "Use distinct Reddit queries"),
    youtubeQueries: storedProfile.shape.youtubeQueries
      .min(1)
      .refine(distinctLabels, "Use distinct YouTube queries"),
  });
  const schema = strict.transform(
    ({ product, alternatives, exaQuery, ...profile }) => ({
      ...profile,
      ...(product === null ? {} : { product }),
      ...(alternatives === null ? {} : { alternatives }),
      ...(exaQuery === null ? {} : { exaQuery }),
    }),
  );
  return repairable(schema, (value, warnings) => {
    const fields = modelObject(
      value,
      strict.shape,
      "Research profile",
      warnings,
    );
    const category = topic.safeParse(fields.category);
    if (!category.success) return null;
    const keep = (
      field: "personas" | "redditQueries" | "youtubeQueries" | "alternatives",
      max: number,
    ) =>
      keepValid(
        modelList(
          fields[field] ?? undefined,
          `Research profile ${field}`,
          warnings,
        ),
        topic,
        `Research profile ${field}`,
        warnings,
        {
          max,
          unique: (name) => [name.toLowerCase()],
        },
      );
    const reddit = keep("redditQueries", redditQueries);
    const youtube = keep("youtubeQueries", youtubeQueries);
    if (!reddit.length && !youtube.length && !exa) return null;
    const exaQuery = topic.safeParse(fields.exaQuery).data;
    if (fields.exaQuery != null && exaQuery === undefined)
      warnings.push("Research profile dropped 1 invalid Exa query.");
    const product = productDescription.safeParse(fields.product).data;
    if (fields.product != null && product === undefined)
      warnings.push("Research profile dropped 1 invalid product description.");
    const alternatives = keep("alternatives", 4);
    return {
      category: category.data,
      ...(product === undefined ? {} : { product }),
      ...(alternatives.length ? { alternatives } : {}),
      personas: keep("personas", 6),
      redditQueries: reddit,
      youtubeQueries: youtube,
      ...(exaQuery === undefined ? {} : { exaQuery }),
    };
  });
}

export const profileSchema = profileModelSchema();
export type Profile = z.output<typeof profileSchema>;
export function parseProfile(value: WarehouseValue, warnings: string[] = []) {
  return validateReply(value, profileSchema, warnings);
}

const voiceSchema = z.object({
  source: z.enum(["reddit", "youtube", "web"]),
  url: z.string(),
  title: z.string().nullable(),
  text: z.string(),
  score: z.number(),
});
export type Voice = z.output<typeof voiceSchema>;

export const buyerResearchSchema = z.object({
  profile: storedProfile,
  voices: z.array(voiceSchema).min(2),
  warnings: z.array(z.string()),
});
export type BuyerResearch = z.output<typeof buyerResearchSchema>;

function sourceUrl(
  value: WarehouseValue | undefined,
  source: "reddit" | "youtube",
) {
  const raw = string(value);
  const url = httpUrl(
    source === "reddit" && raw?.startsWith("/r/")
      ? `https://www.reddit.com${raw}`
      : raw,
  );
  if (!url) return null;
  const target = new URL(url);
  const host = target.hostname.replace(/^(?:www|old|m)\./, "");
  if (
    source === "reddit" &&
    (host !== "reddit.com" || !target.pathname.includes("/comments/"))
  )
    return null;
  if (
    source === "youtube" &&
    !(
      (host === "youtube.com" &&
        target.pathname === "/watch" &&
        target.searchParams.get("v")) ||
      (host === "youtu.be" && target.pathname.length > 1)
    )
  )
    return null;
  target.hash = "";
  if (source === "reddit") target.search = "";
  else {
    const id =
      host === "youtu.be"
        ? target.pathname.slice(1)
        : target.searchParams.get("v");
    return id
      ? `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`
      : null;
  }
  return target.href;
}

function flattenComments(
  items: WarehouseValue | undefined,
  depth = 0,
): WarehouseValue[] {
  if (depth === 3) return [];
  return array(items)
    .slice(0, 50)
    .flatMap((item) => {
      const { replies } = record(item);
      const nested = record(replies);
      return [
        item,
        ...flattenComments(
          Array.isArray(replies) ? replies : (nested.items ?? nested.comments),
          depth + 1,
        ),
      ];
    });
}

function evidence(item: WarehouseValue | undefined) {
  const text = string(item)?.replace(/\s+/g, " ");
  if (
    !text ||
    text.length < 20 ||
    /^(?:\[deleted\]|\[removed\])$/i.test(text) ||
    (text.length < 200 && /https?:\/\/\S+/.test(text))
  )
    return null;
  return text.slice(0, 700);
}

export async function collectVoices(
  plan: Profile,
  exa: boolean,
  read: ReadTool,
) {
  const seen = new Set<string>();
  const urls = new Set<string>();
  const warnings: string[] = [];
  let deliveryWarning: string | null = null;
  const voices: Voice[] = [];
  const add = (
    voice: Omit<Voice, "text">,
    body: WarehouseValue | undefined,
  ) => {
    const text = evidence(body);
    if (!text || seen.has(text.toLowerCase())) return;
    seen.add(text.toLowerCase());
    voices.push({ ...voice, text });
  };
  const request = async (
    tool: ToolId,
    input: Record<string, WarehouseValue>,
  ) => {
    try {
      const result = record(await read(tool, input));
      if (result.success === false)
        warnings.push(`${tool} returned an unsuccessful response`);
      return result;
    } catch (error) {
      if (error instanceof DailyLimitError) throw error;
      const delivery =
        typeof error === "object"
          ? deliveryFailureForWarning(error, tool)
          : undefined;
      deliveryWarning ??= delivery ?? null;
      warnings.push(delivery ?? `${tool} could not be read`);
      return {};
    }
  };

  for (const query of new Set(plan.redditQueries)) {
    const result = await request(toolIds.reddit, {
      query,
      sort: "relevance",
      timeframe: "year",
      trim: true,
    });
    if (!Array.isArray(result.posts))
      warnings.push("Reddit search results were unavailable");
    const selected = array(result.posts)
      .map(record)
      .flatMap((post) => {
        const url = sourceUrl(post.permalink ?? post.url, "reddit");
        return url && !urls.has(url) ? [{ post, url }] : [];
      })
      .sort(
        (a, b) => (integer(b.post.score) ?? 0) - (integer(a.post.score) ?? 0),
      )[0];
    if (!selected) continue;
    const { post, url } = selected;
    urls.add(url);
    const title = string(post.title);
    if (post.selftext)
      add(
        { source: "reddit", url, title, score: integer(post.score) ?? 0 },
        post.selftext,
      );
    const comments = await request(toolIds.redditComments, { url, trim: true });
    const best = flattenComments(comments.comments)
      .map(record)
      .filter(
        (comment) =>
          !["AutoModerator", "[deleted]", "[removed]"].includes(
            string(comment.author) ?? "",
          ) && evidence(comment.body),
      );
    for (const comment of best
      .sort((a, b) => (integer(b.score) ?? 0) - (integer(a.score) ?? 0))
      .slice(0, 14))
      add(
        { source: "reddit", url, title, score: integer(comment.score) ?? 0 },
        comment.body,
      );
  }

  for (const query of new Set(plan.youtubeQueries)) {
    const result = await request(toolIds.youtube, { query, type: "videos" });
    if (!Array.isArray(result.videos))
      warnings.push("YouTube search results were unavailable");
    const selected = array(result.videos)
      .map(record)
      .flatMap((video) => {
        const url = sourceUrl(video.url, "youtube");
        return url && !urls.has(url) ? [{ video, url }] : [];
      })[0];
    if (!selected) continue;
    const { video, url } = selected;
    urls.add(url);
    const comments = await request(toolIds.youtubeComments, { url });
    const best = array(comments.comments)
      .map(record)
      .flatMap((comment) => {
        const text = evidence(comment.content ?? comment.text);
        return text
          ? [
              {
                text,
                score:
                  integer(record(comment.engagement).likes ?? comment.likes) ??
                  0,
              },
            ]
          : [];
      });
    for (const comment of best.sort((a, b) => b.score - a.score).slice(0, 14))
      add(
        {
          source: "youtube",
          url,
          title: string(video.title),
          score: comment.score,
        },
        comment.text,
      );
  }

  if (exa) {
    const result = await request(toolIds.exa, {
      query:
        plan.exaQuery ?? `${plan.category} customer reviews and complaints`,
      numResults: 6,
      excludeDomains: ["reddit.com", "youtube.com"],
      contents: { text: { maxCharacters: 1500 } },
    });
    for (const item of array(result.results).map(record).slice(0, 6)) {
      const url = httpUrl(item.url);
      if (url)
        add(
          { source: "web", url, title: string(item.title), score: 0 },
          item.text,
        );
    }
  }
  return {
    voices: voices.slice(0, maxVoices),
    deliveryWarning,
    warnings: [...new Set(warnings)],
  };
}
