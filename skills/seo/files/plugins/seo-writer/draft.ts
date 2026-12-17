import { z } from "zod";
import {
  droppedItems,
  generateModelReply,
  keepValid,
  semanticRepairInstruction,
  structuralSchema,
} from "./model-contract.js";
import type { LlmModel, LlmRequest, WarehouseValue } from "@graphed/cloud-sdk";
import type { Brief, Link, Llm } from "./brief.js";
import { sectionModel } from "./budget.js";
import type { Voice } from "./inputs.js";
import { headingKey, tokens, type Page } from "./pages.js";
import { assignDraftLinks, isProductPage } from "./draft-links.js";
import { productClaimWarnings } from "./draft-claims.js";
import {
  draftWordBudgets,
  endingTokenLimit,
  introTokenLimit,
  maxSectionTokens,
  markdownHeadingTokens,
  proseTokens,
  sectionGroups,
  sectionRepairInstruction,
  sectionTokenLimit,
} from "./draft-shared.js";

export { draftCallCount, maxDraftCalls } from "./draft-shared.js";

const articleSchema = z.object({
  title: z.string().trim().min(1).max(240),
  metaDescription: z.string().trim().min(1).max(2000),
  excerpt: z.string().trim().min(1).max(1000),
  markdown: z.string().trim().min(1).max(85_000),
  slug: z.string().optional(),
  faq: z
    .array(
      z.object({
        question: z.string().trim().min(1).max(240),
        answer: z.string().trim().min(1).max(1500),
      }),
    )
    .max(30),
});
type Article = z.output<typeof articleSchema>;

function slugify(value: string) {
  return value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .slice(0, 80)
    .replace(/^-|-$/g, "");
}

function plain(value: string, linkText?: (label: string, url: string) => string) {
  return value
    .replace(
      /!?\[([^\]]*)\]\((<[^>]*>|[^\s)]+)(?:\s+"[^"]*")?\)/g,
      (_match, label: string, url: string) => linkText?.(label, url) ?? label,
    )
    .replace(/<[^>]*>/g, "")
    .trim();
}

const wordSegmenter = new Intl.Segmenter("en", { granularity: "word" });
const sentenceSegmenter = new Intl.Segmenter("en", { granularity: "sentence" });
const metaProse =
  /^(?:[-*+>_"“\s]|\d+\.[ \t])*(?:(?:in )?this (?:section|article|guide|chapter|post)\b|(?:in )?the (?:sections?|chapters?) (?:below|that follow)\b|(?:we(?: will|['’]ll)|let['’]s) (?:explore|delve into|walk you through|cover|discuss|look at)\b)|\b(?:walks you through|(?:covered|addressed|discussed|outlined|explored) in this (?:section|article|guide|chapter|post)|this (?:section|article|guide|chapter|post) (?:covers?|addresses?|will|explores?|discusses?))\b/i;
const outlineQuestions = /:\s*[^.!?]+\?$/;
const labeledLink =
  /^[^:[\]\n.!?]{1,100}:\s*(?:read(?: about)?|review(?:ing)?|see|check out|learn about|explore)\b[^\n]*\[[^\]]+\]\([^)]+\)/i;

function wordCount(text: string) {
  let words = 0;
  for (const { isWordLike } of wordSegmenter.segment(text)) {
    if (isWordLike) words++;
  }
  return words;
}

const conclusionWordLimit = 120;
// Ask for 120 words but only reject a reply that rewrites the article.
const conclusionWordCeiling = 200;

export function assembleDraft(
  keyword: string,
  article: Article,
  links: Link[],
  questions: string[],
  conclusion?: string,
) {
  const seen = new Set<string>();
  const sections = plain(article.markdown).split(/(?=^##[ \t])/m);
  const faq = questions.map((question) => {
    const answer = article.faq.find(
      (row) => row.question.toLowerCase() === question.toLowerCase(),
    )?.answer;
    if (!answer)
      throw new Error(`Draft did not answer the brief question: ${question}`);
    return `### ${plain(question)}\n\n${plain(answer)}`;
  });
  if (faq.length) sections.push(`## FAQ\n\n${faq.join("\n\n")}`);
  if (conclusion) sections.push(`## Conclusion\n\n${conclusion}`);
  const placedLinks: Link[] = [];
  for (const { url, anchor, section } of links) {
    const safeUrl = URL.parse(url);
    if (
      !safeUrl ||
      !["http:", "https:"].includes(safeUrl.protocol) ||
      seen.has(safeUrl.href)
    )
      continue;
    seen.add(safeUrl.href);
    const key = headingKey(plain(section));
    const index = sections.findIndex((chunk) => {
      const heading = chunk.match(/^##\s+([^\n]+)/)?.[1];
      return heading !== undefined && headingKey(heading) === key;
    });
    if (index < 0) continue;
    const [heading = "", ...lines] = (sections[index] ?? "")
      .trimEnd()
      .split("\n");
    const label = anchor.replace(/[\[\]\\\r\n]/g, " ").trim();
    if (!label) continue;
    const href = safeUrl.href.replaceAll("(", "%28").replaceAll(")", "%29");
    const body = lines.join("\n");
    const pattern = new RegExp(
      `(^|[^\\p{L}\\p{N}])(${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})(?![\\p{L}\\p{N}])`,
      "iu",
    );
    let inserted = false;
    const replacement = body
      .split("\n")
      .map((line) =>
        /^\s*#/.test(line)
          ? line
          : line
              .split(/(\[[^\]]+\]\([^\s)]+\)|`[^`]*`)/g)
              .map((part, index) =>
                index % 2 || inserted
                  ? part
                  : part.replace(
                      pattern,
                      (_match, before: string, matched: string) => {
                        inserted = true;
                        return `${before}[${matched}](${href})`;
                      },
                    ),
              )
              .join(""),
      )
      .join("\n");
    if (!inserted) continue;
    sections[index] = `${heading}\n${replacement}\n\n`;
    placedLinks.push({
      url: href,
      anchor: label,
      section: heading.startsWith("## ") ? heading.slice(3).trim() : section,
    });
  }
  const markdown = sections
    .map((part) => part.trim())
    .filter(Boolean)
    .join("\n\n");
  const meta = plain(article.metaDescription).replace(/\s+/g, " ");
  const metaDescription =
    meta.length <= 160
      ? meta
      : meta
          .slice(0, 157)
          .replace(/\s+\S*$/, "")
          .trim() + "…";
  return {
    title: plain(article.title),
    slug:
      slugify(article.slug || article.title) || slugify(keyword) || "article",
    metaDescription,
    excerpt: plain(article.excerpt),
    markdown,
    wordCount: wordCount(plain(markdown)),
    placedLinks,
  };
}

export type DraftInput = {
  keyword: string;
  language: string;
  profile: Voice;
  brandName?: string;
  product?: string;
  domain?: string;
  pages?: Page[];
  ownUrl?: string;
  brief: Brief;
};

export const introSchema = articleSchema
  .omit({ faq: true })
  .required({ slug: true });
export const endingSchema = articleSchema.pick({ markdown: true, faq: true });
const draftSchemas = {
  intro: introSchema,
  ending: endingSchema,
};
type DraftPart = keyof typeof draftSchemas | "sections";

export function draftContext(request: Pick<LlmRequest, "messages">) {
  const content = request.messages[1]?.content;
  return typeof content === "string" ? content : "";
}

function sectionText({ h2, h3, points = [] }: Brief["outline"][number]) {
  return [h2, ...h3, ...points].join(" ");
}

const sectionOutline = z.object({
  h2: z.string(),
  h3: z.array(z.string()),
  bodyWords: z.array(z.number().int().positive()),
});

function sectionBudgets(brief: Brief) {
  const { intro, ending } = draftWordBudgets(brief);
  const available = Math.max(
    brief.outline.length,
    brief.targetWords - intro - ending,
  );
  let index = 0;
  return sectionGroups(brief).map((group) =>
    group.map((section) => {
      const count = brief.outline.length;
      const words =
        Math.floor(available / count) + Number(index++ < available % count);
      const bodies = section.h3.length + 1;
      const bodyWords = Array.from({ length: bodies }, (_, position) =>
        Math.max(
          1,
          Math.floor(words / bodies) + Number(position < words % bodies),
        ),
      );
      return { ...section, bodyWords };
    }),
  );
}

function related(value: string, terms: Set<string>) {
  return [...tokens(value)].some((word) => terms.has(word));
}

export function draftPlan(input: DraftInput) {
  const { brief, keyword, language, profile } = input;
  const brandName = input.brandName?.trim();
  const product = input.product?.trim() || brandName;
  const { brandVoice, audience, cta, avoid } = profile;
  const context = {
    keyword,
    language,
    profile: { brandVoice, audience, cta, avoid, brandName, product },
  };
  const headings = brief.outline.map(({ h2 }) => h2);
  const wordBudgets = draftWordBudgets(brief);
  const facts = brief.facts ?? [];
  const { links } = assignDraftLinks(input);
  const editorialBrief = {
    intent: brief.intent,
    angle: brief.angle,
    targetWords: brief.targetWords,
    outline: headings,
    questions: brief.questions,
    terms: brief.terms,
  };
  function entry(
    part: DraftPart,
    instruction: string,
    target: object,
    expectedOutputTokens: number,
    maxTokens = introTokenLimit,
    model?: LlmModel,
  ) {
    const request: Parameters<Llm>[0] = {
      ...(model && { model }),
      maxTokens,
      ...(part === "sections" ? {} : { schema: structuralSchema(draftSchemas[part]) }),
      messages: [
        {
          role: "system",
          content: [
            "Write the requested portion of the article in the requested language and saved brand voice, for the saved audience. Use the brief as editorial guidance. Do not invent claims. Use only product facts supplied in the brief or brand context, including quantities, prices, serving sizes, ingredients and benefits.",
            "Write directly about the topic. Omit meta-prose such as ‘This section…’, ‘This guide covers…’, ‘in the sections below’ and ‘we will explore’.",
            "Use the supplied brand name and product context to make the article specific. Where relevant, name the brand or product naturally.",
            part === "sections"
              ? "Weave each assigned internalLinks entry into an existing sentence in its named H2. Use the exact descriptive anchor and URL as an inline Markdown link. Avoid standalone link lead-ins such as ‘Learn more: read about…’. Use only assigned URLs."
              : "Use Markdown paragraphs and lists without hyperlinks.",
            instruction,
            ...(part === "sections"
              ? []
              : [
                  "Use no headings. Fit the JSON response within the token limit.",
                ]),
          ].join(" "),
        },
        {
          role: "user",
          content: JSON.stringify({ ...context, ...target }),
        },
      ],
    };
    return { part, request, expectedOutputTokens };
  }
  return [
    entry(
      "intro",
      `Return JSON with title, slug, metaDescription (up to 160 characters), excerpt and markdown for the introduction only, around ${wordBudgets.intro} words. Choose the most specific brief meta option as the basis for the meta description and refine it to reflect the keyword, angle, and concrete takeaways in the outline. Avoid generic promises.`,
      {
        brief: {
          ...editorialBrief,
          facts,
          titles: brief.titles,
          metaOptions: brief.metaOptions,
        },
      },
      proseTokens(wordBudgets.intro) + 120,
    ),
    ...sectionBudgets(brief).map((group) => {
      const outline = group.map((section) => {
        const terms = tokens(sectionText(section));
        return {
          ...section,
          factNumbers: facts.flatMap((fact, index) =>
            related(fact, terms) ? [index + 1] : [],
          ),
        };
      });
      const terms = tokens(
        outline.flatMap(({ h2, h3 }) => [h2, ...h3]).join(" "),
      );
      const bodyWords = outline.flatMap((section) => section.bodyWords);
      const headings = outline.flatMap(({ h2, h3 }) => [h2, ...h3]);
      const internalLinks = links.filter(({ section }) =>
        outline.some(({ h2 }) => h2 === section),
      );
      const linkTokens = internalLinks.reduce(
        (total, { url }) => total + Math.ceil(url.length / 3) + 4,
        0,
      );
      return entry(
        "sections",
        [
          "Return only Markdown. Copy each exact heading line below in order, including its literal ## or ### prefix. Put each assigned ### H3 heading on its own line, even when the H2 opening already mentions its topic. Write opening copy directly under each H2 before its first H3. Target the corresponding word counts in bodyWords, starting with the H2 opening. Develop every body with concrete actions and advice for the audience.",
          "Use relevant brief facts, starting with the entries listed in factNumbers (numbered from 1). Preserve their numbers, units and qualifiers. In each H2, name the brand or product naturally when it is relevant to the advice. Follow the assigned points and angle. Use only supported brand or product claims.",
          ...outline.flatMap(({ h2, h3 }) => [
            `## ${headingLabel(h2)}`,
            ...h3.map((heading) => `### ${headingLabel(heading)}`),
          ]),
        ].join("\n"),
        {
          brief: {
            ...editorialBrief,
            facts,
            entities: brief.entities,
          },
          outline,
          questions: brief.questions.filter((question) =>
            related(question, terms),
          ),
          internalLinks,
        },
        proseTokens(bodyWords.reduce((total, words) => total + words, 0)) +
          markdownHeadingTokens(headings) +
          linkTokens +
          24,
        Math.min(
          maxSectionTokens,
          sectionTokenLimit(bodyWords, headings) + linkTokens,
        ),
        sectionModel,
      );
    }),
    ...(brief.questions.length
      ? [
          entry(
            "ending",
            `Write only the conclusion (at most ${conclusionWordLimit} words) and the FAQ answers. Do not repeat or rewrite the earlier sections. Aim for about ${wordBudgets.conclusion} words in the conclusion. Put it in markdown and answer each question in faq in one or two short sentences. Copy each question verbatim.`,
            {
              angle: brief.angle,
              facts,
              earlierHeadings: headings,
              questions: brief.questions,
            },
            proseTokens(wordBudgets.ending) +
              markdownHeadingTokens(brief.questions) +
              24,
            endingTokenLimit(brief.questions.length),
          ),
        ]
      : []),
  ];
}

const body = (markdown: string) =>
  plain(markdown)
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .trim();

type SectionOutline = z.output<typeof sectionOutline>[];

function headingLabel(heading: string) {
  return plain(heading).replace(/\s+/g, " ");
}

function sectionNeeds(outline: SectionOutline, copy: string[][]) {
  return outline.flatMap(({ h2, h3, bodyWords }, row) =>
    [h2, ...h3].flatMap((heading, position) => {
      const target = bodyWords[position] ?? 1;
      const minimum = Math.min(
        target,
        Math.max(Math.ceil(target * 0.4), h3.length ? 1 : 60),
      );
      const actual = wordCount(copy[row]?.[position] ?? "");
      if (!actual)
        return [
          position
            ? `${heading}: missing H3 heading or body (target ${target} words)`
            : `${heading}: missing opening (target ${target} words)`,
        ];
      return actual < minimum
        ? [
            `${heading}: ${actual} words (minimum ${minimum}, target ${target} words)`,
          ]
        : [];
    }),
  );
}

const headingLine = /^ {0,3}(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/;

function stripSectionFence(text: string) {
  return text
    .trim()
    .replace(
      /^```(?:json|markdown|md)?[ \t]*(?:\r?\n|$)|\r?\n```[ \t]*$/gi,
      "",
    );
}

function markdownStrings(value: WarehouseValue): string[] {
  if (typeof value === "string") return [stripSectionFence(value)];
  if (Array.isArray(value)) return value.flatMap(markdownStrings);
  if (value && typeof value === "object")
    return Object.values(value).flatMap(markdownStrings);
  return [];
}

function unwrapSectionReply(text: string, outline: SectionOutline) {
  const unfenced = stripSectionFence(text);
  let value: WarehouseValue;
  try {
    value = z.json().parse(JSON.parse(unfenced));
  } catch {
    if (!/^\s*(?:\{\s*(?:"|$)|\[\s*(?:\[|\{|"|$))/.test(unfenced))
      return { markdown: unfenced };
    // A truncated wrapper can still contain complete JSON strings with prose.
    const strings = Array.from(
      unfenced.matchAll(/"(?:[^"\\]|\\.)*"/g),
      ({ 0: quoted, index }) => {
        if (/^\s*:/.test(unfenced.slice(index + quoted.length))) return "";
        try {
          return z.string().parse(JSON.parse(quoted));
        } catch {
          return "";
        }
      },
    );
    return {
      markdown: strings.join("\n\n"),
      warnings: ["Incomplete section JSON wrapper."],
    };
  }
  const wrapped = z
    .object({ sections: z.array(z.json()) })
    .safeParse(value).data;
  const rows = wrapped?.sections;
  if (rows?.length === outline.length) {
    const hasHeadings = markdownStrings(rows).some((copy) =>
      copy.split(/\r?\n/).some((line) => headingLine.test(line)),
    );
    if (
      !hasHeadings &&
      rows.every(
        (row, index) =>
          Array.isArray(row) &&
          row.length === (outline[index]?.h3.length ?? 0) + 1,
      )
    ) {
      let invalid = 0;
      const copy = rows.map((row) =>
        Array.isArray(row)
          ? row.map((item) => {
              const copy = body(markdownStrings(item).join("\n\n"));
              if (typeof item !== "string" && !copy) invalid++;
              return wordCount(copy) ? copy : "";
            })
          : [],
      );
      const warning = droppedItems("section items", {
        invalid,
        duplicate: 0,
        overLimit: 0,
      });
      return { copy, warnings: warning ? [warning] : [] };
    }
    if (!hasHeadings)
      return {
        markdown: outline
          .map(({ h2 }, index) =>
            [
              `## ${headingLabel(h2)}`,
              ...markdownStrings(rows[index] ?? null),
            ].join("\n\n"),
          )
          .join("\n\n"),
        warnings: ["Merged section copy without matching positional parts."],
      };
  }
  return { markdown: markdownStrings(value).join("\n\n") };
}

function readSectionCopy(text: string, outline: SectionOutline) {
  const reply = unwrapSectionReply(text, outline);
  if (reply.copy) return { copy: reply.copy, warnings: reply.warnings };
  const headings = outline.flatMap(({ h2, h3 }, row) =>
    [h2, ...h3].map((label, position) => ({
      label,
      row,
      position,
      key: headingKey(headingLabel(label)),
      level: position ? 3 : 2,
      lines: [] as string[],
    })),
  );
  const warnings = new Set(reply.warnings);
  const seen = new Set<number>();
  let current = 0;
  for (const line of reply.markdown.split(/\r?\n/)) {
    const match = line.match(headingLine);
    if (!match) {
      headings[current]?.lines.push(line);
      continue;
    }
    const [, marks = "", label = ""] = match;
    const key = headingKey(headingLabel(label));
    const candidates = headings.flatMap((heading, index) =>
      heading.key === key ? [index] : [],
    );
    const sameLevel = candidates.filter(
      (index) => headings[index]?.level === marks.length,
    );
    const matching = sameLevel.length ? sameLevel : candidates;
    const inSection = matching.filter(
      (index) => headings[index]?.row === headings[current]?.row,
    );
    const next =
      inSection.find((index) => index >= current) ??
      inSection[0] ??
      matching.find((index) => index > current) ??
      matching[0];
    if (next === undefined) {
      warnings.add(
        `Unexpected heading “${label}” under “${headings[current]?.label ?? ""}”.`,
      );
      continue;
    }
    const heading = headings[next];
    if (heading?.level !== marks.length || next < current || seen.has(next))
      warnings.add(
        `${heading?.label ?? label}: repeated, out of order, or at the wrong heading level.`,
      );
    current = next;
    seen.add(next);
  }
  const copy = outline.map(({ h2, h3 }) => [h2, ...h3].map(() => ""));
  for (const [index, heading] of headings.entries()) {
    const row = copy[heading.row];
    if (row) {
      const copy = body(heading.lines.join("\n")).replace(/\n{3,}/g, "\n\n");
      row[heading.position] = wordCount(copy) ? copy : "";
    }
    if (heading.level === 2 && !seen.has(index))
      warnings.add(`${heading.label}: missing H2 heading.`);
  }
  return { copy, warnings: [...warnings] };
}

function readSections(
  text: string,
  outline: SectionOutline,
  warnings?: string[],
  clean = (value: string) => value,
) {
  const reply = readSectionCopy(text, outline);
  if (!reply.copy.some((row) => row.some(Boolean)))
    throw new Error(
      [
        "No usable text in the assigned sections",
        ...sectionNeeds(outline, reply.copy),
      ].join("\n"),
    );
  reply.copy = reply.copy.map((row) => row.map(clean));
  const needs = sectionNeeds(outline, reply.copy);
  if (!warnings && (needs.length || reply.warnings.length))
    throw new Error((needs.length ? needs : reply.warnings).join("\n"));
  warnings?.push(
    ...reply.warnings,
    ...needs.map((issue) =>
      issue.includes(": missing H3")
        ? `${issue}. This draft needs review.`
        : issue,
    ),
  );
  return outline.map(({ h2, h3 }, row) => {
    const copy = reply.copy[row];
    return [
      `## ${headingLabel(h2)}`,
      copy?.[0] ?? "",
      ...h3.flatMap((heading, index) => {
        const text = copy?.[index + 1];
        return text ? [`### ${headingLabel(heading)}`, text] : [];
      }),
    ]
      .filter(Boolean)
      .join("\n\n");
  });
}

export function draftReplyOptions(part: string) {
  if (part === "sections")
    return { mergeRepair: true, repairInstruction: sectionRepairInstruction };
  if (part === "ending") return { repairInstruction: semanticRepairInstruction };
}

function readEnding(value: WarehouseValue, questions: string[]) {
  const ending = endingSchema.parse(value);
  if (wordCount(body(ending.markdown)) > conclusionWordCeiling)
    throw new Error(
      `Conclusion must be at most ${conclusionWordLimit} words; do not repeat earlier sections`,
    );
  const checked = keepValid(
    ending.faq,
    (row) => {
      const parsed = endingSchema.shape.faq.element.parse(row);
      return questions.some(
        (question) => question.toLowerCase() === parsed.question.toLowerCase(),
      )
        ? parsed
        : undefined;
    },
    { key: ({ question }) => question.toLowerCase(), max: questions.length },
  );
  const warning = droppedItems("FAQ answers", checked);
  if (warning) throw new Error(warning);
  if (
    !questions.every((question) =>
      ending.faq.some(
        (row) => row.question.toLowerCase() === question.toLowerCase(),
      ),
    )
  )
    throw new Error("Draft response did not answer all brief questions");
  return ending;
}

export function validateDraftPart(value: WarehouseValue, context: string, part: string) {
  if (part === "intro") return introSchema.parse(value);
  if (part === "sections") return readSections(z.string().parse(value), sectionOutlineOf(context));
  if (part === "ending") {
    const { questions } = z
      .object({ questions: z.array(z.string()) })
      .parse(JSON.parse(context));
    return readEnding(value, questions);
  }
  throw new Error("Unrecognized draft part");
}

function sectionOutlineOf(context: string) {
  return z.object({ outline: z.array(sectionOutline) }).parse(JSON.parse(context))
    .outline;
}

/** Keep the longest usable copy at each assigned position. */
export function salvageDraftPart(
  values: WarehouseValue[],
  context: string,
  part: string,
) {
  if (part === "ending") {
    const questions = z
      .object({ questions: z.array(z.string()) })
      .parse(JSON.parse(context)).questions;
    for (const value of [...values].reverse()) {
      try {
        const raw = endingSchema.extend({ faq: z.array(z.json()) }).parse(value);
        if (wordCount(body(raw.markdown)) > conclusionWordCeiling) continue;
        const kept = keepValid(
          raw.faq,
          (row) => {
            const parsed = endingSchema.shape.faq.element.safeParse(row).data;
            return parsed &&
              questions.some(
                (question) =>
                  question.toLowerCase() === parsed.question.toLowerCase(),
              )
              ? parsed
              : undefined;
          },
          {
            key: ({ question }) => question.toLowerCase(),
            max: questions.length,
          },
        );
        const warning = droppedItems("FAQ answers", kept);
        const missing = questions.length - kept.value.length;
        return {
          value: { markdown: raw.markdown, faq: kept.value },
          warnings: [
            warning,
            missing ? `Missing ${missing} FAQ answers.` : "",
          ].filter(Boolean),
        };
      } catch {
        /* Try the earlier reply. */
      }
    }
    return null;
  }
  if (part !== "sections") return null;
  const outline = sectionOutlineOf(context);
  const replies = values.map((value) => readSectionCopy(z.string().parse(value), outline));
  const used = new Set<(typeof replies)[number]>();
  const sections = outline.map(({ h2, h3 }, row) =>
    [h2, ...h3].map((_, position) => {
      let best = "";
      let source: (typeof replies)[number] | undefined;
      for (const reply of replies) {
        const copy = reply.copy[row]?.[position] ?? "";
        if ((!best && copy) || wordCount(copy) > wordCount(best)) {
          best = copy;
          source = reply;
        }
      }
      if (source) used.add(source);
      return best;
    }),
  );
  if (!sections.some((row) => row.some(Boolean))) return null;
  return {
    value: JSON.stringify({ sections }),
    warnings: [...new Set([...used].flatMap((reply) => reply.warnings))],
  };
}

export function parseDraft(
  input: DraftInput,
  outputs: WarehouseValue[],
  modelWarnings: string[] = [],
) {
  const [first, ...rest] = outputs;
  const intro = introSchema.parse(first);
  const { brief } = input;
  const groups = sectionBudgets(brief);
  const warnings = [...modelWarnings];
  let removed = 0;
  function clean(markdown: string) {
    return markdown
      .split(/(\n[ \t]*\n|\n(?= {0,3}(?:[-*+>]|\d+\.)[ \t]))/)
      .map((paragraph, index) => {
        if (index % 2) return paragraph;
        const sentences = [...sentenceSegmenter.segment(paragraph)];
        const lead = plain(sentences[0]?.segment ?? "");
        // A roadmap can introduce several bare questions in the same paragraph.
        const roadmap = metaProse.test(lead) && outlineQuestions.test(lead);
        let followUp = roadmap;
        const kept = sentences.filter(({ segment }) => {
          const sentence = plain(segment);
          if (metaProse.test(sentence)) return false;
          if (
            followUp &&
            (/\?$/.test(sentence) || /^these (?:answers|questions)\b/i.test(sentence))
          )
            return false;
          followUp = false;
          return true;
        });
        const count = sentences.length - kept.length;
        removed += count;
        return count
          ? kept
              .map(({ segment }) => segment)
              .join("")
              .trim()
          : paragraph;
      })
      .join("")
      .trim();
  }
  // An empty description or excerpt is worse than a plain one.
  function cleanSummary(text: string) {
    const before = removed;
    const cleaned = clean(text);
    if (cleaned) return cleaned;
    removed = before;
    return text;
  }
  const sections = groups.flatMap((group, index) =>
    readSections(z.string().parse(rest[index]), group, warnings, clean),
  );
  const ending = brief.questions.length
    ? endingSchema.parse(rest[groups.length])
    : null;
  const { links, candidateCount } = assignDraftLinks(input);
  const faq = (ending?.faq ?? [])
    .map(({ question, answer }) => ({ question, answer: clean(answer) }))
    .filter(({ answer }) => answer);
  const draft = assembleDraft(
    input.keyword,
    {
      ...intro,
      markdown: [clean(body(intro.markdown)), ...sections].join("\n\n"),
      excerpt: cleanSummary(intro.excerpt),
      metaDescription: cleanSummary(intro.metaDescription),
      faq,
    },
    links,
    brief.questions.filter((question) =>
      faq.some((row) => row.question.toLowerCase() === question.toLowerCase()),
    ),
    ending ? clean(body(ending.markdown)) : undefined,
  );
  if (removed)
    warnings.push(
      `Removed ${removed} meta-prose sentence(s). This draft needs review.`,
    );
  if (candidateCount >= 3 && draft.placedLinks.length < 3)
    warnings.push(
      `Placed ${draft.placedLinks.length} of at least 3 internal links. This draft needs review.`,
    );
  warnings.push(
    ...productClaimWarnings(input, links, [
      draft.title,
      draft.metaDescription,
      draft.excerpt,
      // Blog and guide titles can contain brand names and event statistics.
      plain(draft.markdown, (label, url) => (isProductPage(url) ? label : "")),
    ]),
  );
  for (const paragraph of draft.markdown.split(/\n+/)) {
    for (const { segment } of sentenceSegmenter.segment(paragraph)) {
      const sentence = segment.trim();
      if (labeledLink.test(sentence))
        warnings.push(`Review internal link wording: "${plain(sentence)}"`);
    }
  }
  return { ...draft, warnings };
}

export async function createDraft(input: DraftInput, llm: Llm) {
  const outputs: WarehouseValue[] = [];
  const warnings: string[] = [];
  for (const { part, request } of draftPlan(input)) {
    const context = draftContext(request);
    const result = await generateModelReply(
      request,
      llm,
      (reply) => validateDraftPart(reply, context, part),
      (replies) => salvageDraftPart(replies, context, part),
      draftReplyOptions(part),
    );
    outputs.push(result.value);
    warnings.push(...result.warnings);
  }
  return parseDraft(input, outputs, warnings);
}

export { storedDraftSchema, type Draft } from "./draft-shared.js";
