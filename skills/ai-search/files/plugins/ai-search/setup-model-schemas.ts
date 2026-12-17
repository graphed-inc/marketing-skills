import { z } from "zod";
import {
  brandFields,
  distinctFromBrand,
  prompt,
  type Project,
} from "./inputs.js";

import { matchesDomain } from "./market.js";

export const draftSchema = z.object(brandFields);

export const suggestions = z.object({
  prompts: z
    .array(
      z.object({
        text: prompt.shape.text,
        topic: prompt.shape.topic.unwrap(),
        funnel: prompt.shape.funnel.unwrap(),
      }),
    )
    .max(10),
  keep: z.array(z.number().int().nonnegative()).max(10).default([]),
});

const genericDomains = [
  "wikipedia.org",
  "reddit.com",
  "youtube.com",
  "linkedin.com",
  "google.com",
  "facebook.com",
  "amazon.com",
  "g2.com",
  "capterra.com",
];

export function draftCompetitorAllowed(
  brand: Pick<Project, "brand" | "domain" | "aliases">,
  competitor: Project["competitors"][number],
) {
  return (
    !genericDomains.some((host) => matchesDomain(competitor.domain, host)) &&
    distinctFromBrand({ ...brand, competitors: [competitor] })
  );
}
