import type { AppSql, AppTools } from "@graphed/cloud-sdk";
import { topPages } from "@graphed-plugins/seo-research/search-console";
import type { Voice } from "./inputs.js";
import { mergePages, readSitemap, type Page } from "./pages.js";
import type { getProject } from "./sources.js";

export async function collectInventory(
  sql: AppSql,
  tools: AppTools,
  project: Awaited<ReturnType<typeof getProject>>,
  voice: Voice,
  itemId: string,
) {
  const [sitemap, gsc, articles] = await Promise.all([
    readSitemap(
      project.domain,
      voice.sitemapUrl ?? `https://${project.domain}/sitemap.xml`,
      tools.fetch.public,
    ),
    topPages(tools.warehouse, { ...project, limit: 500 }).catch(() => null),
    sql<{
      itemId: string;
      slug: string;
      title: string;
      remoteUrl: string | null;
    }>`
      SELECT DISTINCT ON (q.id) q.id AS "itemId", d.result->>'slug' AS slug, d.result->>'title' AS title, d.remote_url AS "remoteUrl"
      FROM "seo-writer".drafts d JOIN "seo-writer".queue q ON q.id = d.item_id
      WHERE q.project_id = ${project.id} AND q.removed_at IS NULL ORDER BY q.id, d.version DESC
    `,
  ]);
  const candidates: Page[] = [
    ...sitemap.map(
      (url): Page => ({ url, title: "", clicks: 0, sources: ["sitemap"] }),
    ),
    ...(gsc?.data ?? []).map(
      ({ page, clicks }): Page => ({
        url: page,
        title: "",
        clicks: Math.min(2_147_483_647, Math.max(0, Math.round(clicks))),
        sources: ["gsc"],
      }),
    ),
    ...articles
      .filter((article) => article.itemId !== itemId)
      .map(
        ({ slug, title, remoteUrl }): Page => ({
          url: remoteUrl ?? `/${slug}/`,
          title,
          clicks: 0,
          sources: ["draft"],
        }),
      ),
  ];
  const inventory = mergePages(project.domain, candidates);
  const existing = articles.find((article) => article.itemId === itemId);
  if (!existing) return inventory;
  const ownUrl = mergePages(project.domain, [
    {
      url: existing.remoteUrl ?? `/${existing.slug}/`,
      title: "",
      clicks: 0,
      sources: ["draft"],
    },
  ])[0]?.url;
  return inventory.filter(({ url }) => url !== ownUrl);
}

export async function draftGrounding(
  sql: AppSql,
  project: Awaited<ReturnType<typeof getProject>>,
  previous: { remoteUrl: string | null; result: { slug: string } } | null,
  refreshUrl?: string,
) {
  const pages = await sql<{
    url: string;
    title: string;
    clicks: number;
    sitemap: boolean;
    gsc: boolean;
  }>`
    SELECT url, title, clicks, sources ? 'sitemap' AS sitemap, sources ? 'gsc' AS gsc
    FROM "seo-writer".pages
    WHERE project_id = ${project.id} AND (sources ? 'sitemap' OR sources ? 'gsc')
  `;
  return {
    brandName: project.name,
    product: project.about?.trim() || project.name,
    domain: project.domain,
    ownUrl:
      refreshUrl ??
      previous?.remoteUrl ??
      (previous ? `/${previous.result.slug}/` : undefined),
    pages: pages.map(
      ({ url, title, clicks, sitemap, gsc }): Page => ({
        url,
        title,
        clicks,
        sources: [
          ...(sitemap ? (["sitemap"] as const) : []),
          ...(gsc ? (["gsc"] as const) : []),
        ],
      }),
    ),
  };
}
