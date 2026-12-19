import { z } from "zod";
import type { WarehouseValue } from "@graphed/cloud-sdk";
import { searchEvidence } from "./inputs.js";

// Allow six sections, metadata, and up to eleven link recommendations,
// including JSON structure and more verbose languages.
export const TOKENS_PER_BRIEF = 2048;

const short = z.string().trim().min(1).max(240);
export const link = z.object({
  url: z.string().max(8192),
  anchor: short,
  section: short,
});
const strings = z.array(short).max(30);
const sectionPoints = z.array(short).max(4).optional();
export const modelBriefSchema = z.object({
  intent: short,
  angle: z.string().trim().min(1).max(1000),
  targetWords: z.number().int().min(250).max(5000),
  outline: z
    .array(z.object({ h2: short, h3: strings, points: sectionPoints }))
    .min(1)
    .max(18),
  questions: strings,
  terms: strings,
  facts: z.array(short).max(8).optional(),
  entities: z.array(short).max(8).optional(),
  titles: strings.min(1),
  metaOptions: strings.min(1),
  links: z.object({
    outbound: z.array(link).max(20),
    inbound: z.array(link).max(20),
  }),
});
const competitor = z.object({
  url: z.string(),
  position: z.number(),
  title: z.string(),
  headings: z.array(z.object({ level: z.number(), text: z.string() })),
});
export const briefSchema = modelBriefSchema.extend({
  competitors: z.array(competitor).default([]),
  searchConsole: searchEvidence.optional(),
  /** Set when the brief updates this page instead of adding an article. */
  refreshUrl: z.string().optional(),
});
export type Brief = z.output<typeof briefSchema>;
export type Link = z.output<typeof link>;

export const voiceResponseSchema = z.object({
  brandVoice: z.string().min(1).max(2000),
  audience: z.string().min(1).max(2000),
});

export function readVoice(value: WarehouseValue) {
  return voiceResponseSchema.parse(value);
}
