import type { AppTools } from "@graphed/cloud-sdk";
import { z } from "zod";
import type { Draft } from "./draft.js";
import { markdownToHtml } from "./markdown.js";

const ghostPost = z.object({
  id: z.string().min(1),
  url: z.string().nullable().optional(),
  status: z.literal("draft"),
});
const wordpressPost = z.object({
  id: z.number().int().positive(),
  link: z.string().nullable().optional(),
  status: z.literal("draft"),
});
type Cms = "ghost" | "wordpress";

export class CmsCreateError extends Error {
  constructor(readonly status: number) {
    super(`CMS draft creation failed (HTTP ${status})`);
  }
}

export async function pushDraft(
  cms: Cms,
  connection: string,
  draft: Omit<Draft, "warnings">,
  allowedUrls: string[],
  fetch: (
    connection: string,
    path: string,
    init?: Parameters<AppTools["fetch"]>[2],
  ) => ReturnType<AppTools["fetch"]>,
) {
  const ghost = cms === "ghost";
  const path = ghost ? "/ghost/api/admin/posts/" : "/wp-json/wp/v2/posts";
  const html = markdownToHtml(draft.markdown, { allowUrls: allowedUrls });
  const post = { title: draft.title, slug: draft.slug, status: "draft" };
  const body = ghost
    ? {
        posts: [
          {
            ...post,
            html,
            meta_description: draft.metaDescription,
            custom_excerpt: draft.excerpt,
          },
        ],
      }
    : { ...post, content: html, excerpt: draft.excerpt };
  const response = await fetch(connection, path, {
    method: "POST",
    body: JSON.stringify(body),
  });
  if (response.status < 200 || response.status >= 300)
    throw new CmsCreateError(response.status);
  if (ghost) {
    const {
      posts: [created],
    } = z
      .object({ posts: z.array(ghostPost).length(1) })
      .parse(JSON.parse(response.body));
    return { id: created.id, url: created.url ?? null };
  }
  const created = wordpressPost.parse(JSON.parse(response.body));
  return { id: String(created.id), url: created.link ?? null };
}
