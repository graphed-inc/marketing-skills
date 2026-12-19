import { useQuery } from "#imports";
import type { MaybeRefOrGetter } from "vue";
import { z } from "zod";
import { briefSchema } from "../../brief-shared";
import { storedDraftSchema } from "../../draft-shared";
import { cms, itemStatus, searchEvidence, voice } from "../../inputs";
import { metricsSchema } from "../../sources";
import { estimateResult, setupResult } from "../utils/sw-data";
import type brief from "../../queries/brief";
import type draft from "../../queries/draft";
import type estimate from "../../queries/estimate";
import type keywordSources from "../../queries/keyword-sources";
import type inventory from "../../queries/page-inventory";
import type projects from "../../queries/projects";
import type queue from "../../queries/queue";
import type setup from "../../queries/setup";
import type usage from "../../queries/usage";

type Queries = {
  brief: typeof brief;
  draft: typeof draft;
  estimate: typeof estimate;
  "keyword-sources": typeof keywordSources;
  "page-inventory": typeof inventory;
  projects: typeof projects;
  queue: typeof queue;
  setup: typeof setup;
  usage: typeof usage;
};

export type SwResult<K extends keyof Queries> = Awaited<
  ReturnType<Queries[K]["handler"]>
>;
export type SwProject = SwResult<"projects">["projects"][number];
export type SwQueueItem = SwResult<"queue">["items"][number];
type Json = z.output<ReturnType<typeof z.json>>;

const name = z.object({ id: z.string(), name: z.string() });
const projectPage = z.object({
  projectId: z.string(),
  nextOffset: z.number().nullable(),
});
const article = z.object({ itemId: z.string(), keyword: z.string() });
const storedBrief = z.object({
  id: z.string(),
  itemId: z.string(),
  createdAt: z.string(),
  result: briefSchema,
});
const draftVersion = z.object({
  id: z.string(),
  briefId: z.string(),
  version: z.number(),
  remoteId: z.string().nullable(),
  remoteUrl: z.string().nullable(),
  createdAt: z.string(),
});
const storedDraft = draftVersion.extend({
  itemId: z.string(),
  result: storedDraftSchema,
  remoteCms: z.string().nullable(),
  remoteConnection: z.string().nullable(),
  pushAttempt: z.string().nullable(),
  pushedAt: z.string().nullable(),
});
const sourceKeyword = metricsSchema.extend({ keyword: z.string() });
const usageRow = z.object({
  calls: z.number(),
  pricedCalls: z.number(),
  reservedCalls: z.number(),
  billedMicros: z.number().nullable(),
  llmCalls: z.number(),
  estimatedCalls: z.number(),
  billedCredits: z.number().nullable(),
});

const resultSchemas: { [K in keyof Queries]: z.ZodType<SwResult<K>> } = {
  brief: article.extend({
    searchConsole: searchEvidence.optional(),
    brief: storedBrief.nullable(),
  }),
  draft: article.extend({
    draft: storedDraft.nullable(),
    versions: z.array(draftVersion),
    links: briefSchema.shape.links.nullable(),
  }),
  estimate: estimateResult,
  "keyword-sources": z.object({
    lists: z.array(name),
    list: name
      .extend({
        keywords: z.array(sourceKeyword),
        nextOffset: z.number().nullable(),
      })
      .nullable(),
    shortlist: z
      .object({
        runId: z.string(),
        completedAt: z.string(),
        keywords: z.array(
          sourceKeyword.extend({
            score: z.number().optional(),
            fit: z.string().optional(),
          }),
        ),
      })
      .nullable(),
  }),
  "page-inventory": projectPage.extend({
    pages: z.array(
      z.object({
        projectId: z.string(),
        url: z.string(),
        title: z.string(),
        clicks: z.number(),
        sources: z.array(z.enum(["sitemap", "gsc", "draft"])),
        collectedAt: z.string(),
      }),
    ),
  }),
  projects: z.object({
    defaultProjectId: z.string(),
    needsSeoResearch: z.boolean(),
    projects: z.array(
      name.extend({
        domain: z.string(),
        language: z.string(),
        profile: voice.nullable(),
        cms,
        cmsConnection: z.string().nullable(),
        hasProfile: z.boolean(),
        dailyDrafts: z.number(),
      }),
    ),
  }),
  queue: projectPage.extend({
    items: z.array(
      z.object({
        id: z.string(),
        keyword: z.string(),
        source: z.string(),
        metrics: metricsSchema,
        priority: z.number(),
        status: itemStatus,
        lastError: z.string().nullable(),
        activeRun: z.string().nullable(),
        createdAt: z.string(),
        updatedAt: z.string(),
        brief: z
          .object({
            id: z.string(),
            intent: z.string(),
            angle: z.string(),
            targetWords: z.number(),
          })
          .nullable(),
        draft: z
          .object({
            id: z.string(),
            briefId: z.string(),
            title: z.string(),
            slug: z.string(),
            wordCount: z.number(),
            version: z.number(),
            remoteId: z.string().nullable(),
            remoteUrl: z.string().nullable(),
          })
          .nullable(),
      }),
    ),
  }),
  setup: setupResult,
  usage: z.object({
    tools: z.array(usageRow.extend({ tool: z.string() })),
    daily: z.array(usageRow.extend({ day: z.string() })),
    runs: z.array(usageRow.extend({ runId: z.string() })),
    unpricedCalls: z.number(),
    knownBilledMicros: z.number(),
    knownBilledCredits: z.number(),
    llmCalls: z.number(),
  }),
};

export function useSwQuery<K extends keyof Queries>(
  name: K,
  input: MaybeRefOrGetter<Json> = {},
) {
  return useQuery<SwResult<K>>(
    `seo-writer/queries/${name}`,
    input,
    resultSchemas[name],
    { awaitInitial: false },
  );
}
