import type { PluginContext } from "@graphed/cloud-sdk";
import { z } from "zod";

export const empty = z.strictObject({});
export const label = z.string().trim().min(1).max(120);
export const identifier = z.string().trim().min(1).max(300);
export const adIdentifier = z.string().trim().min(1).max(600);
export const domain = z
  .string()
  .trim()
  .toLowerCase()
  .transform(
    (value) =>
      value
        .replace(/^https?:\/\//, "")
        .split(/[/?#]/)[0]
        ?.replace(/^www\./, "")
        .replace(/\.$/, "") ?? "",
  )
  .pipe(
    z
      .string()
      .max(253)
      .regex(
        /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/,
      ),
  );
export const platform = z.enum(["meta", "google", "linkedin"]);
export type Platform = z.output<typeof platform>;
export const competitor = z.strictObject({
  name: label,
  domain,
  metaPageId: identifier.optional(),
  metaPageIds: z.array(identifier).optional(),
  googleAdvertiserId: identifier.optional(),
  linkedinCompany: label.optional(),
});
export type Competitor = z.output<typeof competitor>;
const competitors = z
  .array(competitor)
  .max(6)
  .refine(
    (items) =>
      new Set(items.map(({ domain }) => domain)).size === items.length &&
      new Set(items.map(({ name }) => name.toLowerCase())).size ===
        items.length,
    "Choose distinct competitors",
  );
export const competitorList = competitors.refine(
  (items) => items.length >= 2,
  "Add at least two competitors",
);
export const brand = z.strictObject({ domain, name: label });
const editableBrand = z.strictObject({
  domain: z.union([z.literal(""), domain]),
  name: z.string().trim().max(120),
});
export const defaultMaxMetaPages = 15;

const settingsFields = z.strictObject({
  brand: editableBrand.default({ domain: "", name: "" }),
  competitors: competitors.default([]),
  platforms: z
    .array(platform)
    .min(1)
    .max(3)
    .refine(
      (items) => new Set(items).size === items.length,
      "Choose each platform once",
    )
    .default(platform.options),
  adsPerPull: z.number().int().min(1).max(50).default(20),
  maxMetaPages: z.number().int().min(1).max(50).default(defaultMaxMetaPages),
  transcripts: z.boolean().default(false),
  dailyPull: z.boolean().default(false),
  dailyCreditLimit: z.number().int().min(1).max(100_000).default(100),
});
export const draftSettings = settingsFields.refine(
  ({ brand, competitors }) =>
    competitors.every(
      (item) =>
        (!brand.domain ||
          (item.domain !== brand.domain &&
            !item.domain.endsWith(`.${brand.domain}`) &&
            !brand.domain.endsWith(`.${item.domain}`))) &&
        (!brand.name || item.name.toLowerCase() !== brand.name.toLowerCase()),
    ),
  "Competitors must be distinct from the brand",
);
export const settings = draftSettings.refine(
  ({ competitors }) => competitors.length !== 1,
  "Add at least two competitors",
);
export type Settings = z.output<typeof settings>;
export type Context = PluginContext<typeof settings>;

export function readySettings(value: Settings) {
  brand.parse(value.brand);
  competitorList.parse(value.competitors);
  return value;
}

export function listingEnabled(platform: Platform, competitor: Competitor) {
  return platform !== "meta" || selectedMetaPageIds(competitor).length > 0;
}

export function selectedMetaPageIds({ metaPageId, metaPageIds }: Competitor) {
  return [...new Set([...(metaPageId ? [metaPageId] : []), ...(metaPageIds ?? [])])];
}

export const attemptKey = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
export const confirmed = z.strictObject({
  confirmed: z.literal(true),
  attempt: attemptKey.optional(),
});
export const researchInput = confirmed.extend({
  exa: z.boolean().default(false),
  rebuildNeeds: z.boolean().default(false),
});
export const cellInput = z.strictObject({
  runId: identifier.optional(),
  persona: z.number().int().min(0).max(5),
  need: z.number().int().min(0).max(7),
});
export const pageFields = {
  limit: z.number().int().min(1).max(200).default(50),
  offset: z.number().int().min(0).max(100_000).default(0),
};

export const mutationConcurrency = { key: "ad-spy-mutations", limit: 1 };
