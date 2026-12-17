import { z } from "zod";
import { link, type Brief } from "./brief-shared.js";

export const introTokenLimit = 512;
// The platform accepts at most 4,096 output tokens per model call.
export const maxSectionTokens = 4096;

export function sectionTokenLimit(bodyWords: number[], headings: string[]) {
  const prose = Math.ceil(
    bodyWords.reduce((sum, words) => sum + words, 0) * 1.5,
  );
  const headingTokens = markdownHeadingTokens(headings);
  return Math.min(maxSectionTokens, Math.max(384, prose + 72 + headingTokens));
}

export function markdownHeadingTokens(headings: string[]) {
  return headings.reduce(
    (sum, heading) => sum + Math.ceil(heading.length / 3) + 4,
    0,
  );
}

export function proseTokens(words: number) {
  return Math.ceil(words * 1.4);
}

const sectionRepairPrompt =
  "Repair the section Markdown once. Write only the missing or short bodies listed below if any are listed. Copy the exact assigned heading lines, including the literal ### prefix for each listed missing H3. Include the enclosing H2, leaving its opening blank unless requested.";

export function sectionRepairInstruction(issues: string) {
  return `${sectionRepairPrompt}\n${issues}`;
}

export function sectionRepairInputChars(headings: string[]) {
  // Reserve one line of feedback per heading, including the longest word-count note.
  return (
    sectionRepairPrompt.length +
    48 +
    headings.reduce((total, heading) => total + heading.length + 100, 0)
  );
}

export function draftWordBudgets(
  brief: Pick<Brief, "targetWords" | "questions">,
) {
  const conclusion = Math.min(120, Math.round(brief.targetWords * 0.1));
  return {
    conclusion,
    intro: Math.min(150, Math.round(brief.targetWords * 0.12)),
    ending: brief.questions.length
      ? Math.min(
          Math.round(brief.targetWords * 0.35),
          conclusion + brief.questions.length * 30,
        )
      : 0,
  };
}
export const maxDraftCalls = 10;

export function endingTokenLimit(questionCount: number) {
  return Math.min(4096, 384 + questionCount * 128);
}

export function sectionGroups(brief: Pick<Brief, "outline" | "questions">) {
  const limit = maxDraftCalls - 1 - Number(brief.questions.length > 0);
  const groups = brief.outline.slice(0, limit).map((heading) => [heading]);
  groups.at(-1)?.push(...brief.outline.slice(limit));
  return groups;
}

export function draftCallCount(brief: Pick<Brief, "outline" | "questions">) {
  return 1 + sectionGroups(brief).length + Number(brief.questions.length > 0);
}

// Client-safe: the app parses stored drafts without loading the draft pipeline.
export const storedDraftSchema = z.object({
  title: z.string(),
  metaDescription: z.string(),
  excerpt: z.string(),
  markdown: z.string(),
  slug: z.string(),
  wordCount: z.number().int().nonnegative(),
  placedLinks: z.array(link),
  // Editorial warnings about draft content remaining after one repair.
  warnings: z.array(z.string()).default([]),
});

export type Draft = z.output<typeof storedDraftSchema>;
