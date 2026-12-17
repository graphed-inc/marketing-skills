import { z } from "zod";
import { competitorList, type Competitor } from "../../inputs.js";
import { matchMetaPages } from "../../meta-matches.js";

const candidate = z.object({
  id: z.string(),
  name: z.string(),
  region: z.string().nullable().optional(),
  verified: z.boolean().optional(),
});
export const lookup = z.object({
  candidates: z.array(
    z.object({
      competitor: z.object({
        domain: z.string(),
        metaPageId: z.string().optional(),
        metaPageIds: z.array(z.string()).optional(),
      }),
      meta: z.array(candidate),
      metaAdvertisers: z.array(candidate.extend({ exactDomain: z.boolean() })).optional(),
      google: z.array(candidate),
      linkedinCompany: z.string(),
      errors: z.array(z.string()),
    }),
  ),
});
export type Lookup = z.output<typeof lookup>;
export function applyMetaDefaults(rows: Competitor[], result: Lookup) {
  const byDomain = new Map(result.candidates.map((match) => [match.competitor.domain, match]));
  return rows.map((row) => {
    if (row.metaPageId || row.metaPageIds !== undefined) return row;
    const match = byDomain.get(row.domain);
    const id = match?.competitor.metaPageId ?? matchMetaPages(row, match?.meta ?? []).defaultPageId;
    const ids = match?.competitor.metaPageIds;
    return {
      ...row,
      ...(id ? { metaPageId: id } : {}),
      ...(ids?.length ? { metaPageIds: ids } : {}),
    };
  });
}

export function parseMetaPageId(value: string) {
  const input = value.trim();
  const isPageId = (id: string) => /^\d{1,300}$/.test(id);
  if (isPageId(input)) return input;
  const url = URL.parse(input);
  if (
    !url ||
    !["http:", "https:"].includes(url.protocol) ||
    !["facebook.com", "www.facebook.com", "m.facebook.com"].includes(url.hostname) ||
    url.username || url.password ||
    !/^\/ads\/library\/?$/.test(url.pathname)
  ) return undefined;
  const id = url.searchParams.get("view_all_page_id") ?? url.searchParams.get("page_id");
  return id && isPageId(id) ? id : undefined;
}

export const emptyCompetitor = () => ({ name: "", domain: "" });

export const encodedCompetitors = z.string().superRefine((value, ctx) => {
  try {
    const parsed = competitorList.safeParse(JSON.parse(value));
    if (parsed.success) return;
    for (const issue of parsed.error.issues) {
      ctx.addIssue({
        code: "custom",
        path: issue.path,
        message: issue.message,
      });
    }
  } catch {
    ctx.addIssue({
      code: "custom",
      message: "Enter two to six distinct competitors.",
    });
  }
});
