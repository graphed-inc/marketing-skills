import { webUrl } from "./sw-data.js";

type Inline =
  | { type: "text" | "strong" | "em" | "code"; text: string }
  | { type: "link"; text: string; href: string };
type Block =
  | { type: "heading"; level: number; inline: Inline[] }
  | { type: "paragraph"; inline: Inline[] }
  | { type: "list"; ordered: boolean; items: Inline[][] }
  | { type: "code"; text: string };

function parseInline(line: string): Inline[] {
  const tokens: Inline[] = [];
  const pattern =
    /`([^`]+)`|\[([^\]\n]+)\]\(([^\s)]+)\)|\*\*([^*]+)\*\*|\*([^*]+)\*/g;
  let end = 0;
  for (const match of line.matchAll(pattern)) {
    const [literal, code, label, url, strong, emphasis] = match;
    const before = line.slice(end, match.index);
    if (before) tokens.push({ type: "text", text: before });
    end = match.index + literal.length;
    if (code) tokens.push({ type: "code", text: code });
    else if (label && url) {
      const href = webUrl(url);
      tokens.push(
        href
          ? { type: "link", text: label, href }
          : { type: "text", text: literal },
      );
    } else if (strong) tokens.push({ type: "strong", text: strong });
    else if (emphasis) tokens.push({ type: "em", text: emphasis });
  }
  if (end < line.length) tokens.push({ type: "text", text: line.slice(end) });
  return tokens;
}

const heading = /^(#{1,6})\s+(.+)$/;
const list = /^([-+*]|\d+\.)\s+(.+)$/;
const fence = /^```/;

export function parseMarkdown(markdown: string): Block[] {
  const blocks: Block[] = [];
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  let index = 0;
  while (index < lines.length) {
    const line = (lines[index++] ?? "").trim();
    if (!line) continue;
    const title = heading.exec(line);
    const bullet = list.exec(line);
    if (title) {
      blocks.push({
        type: "heading",
        level: title[1]?.length ?? 2,
        inline: parseInline(title[2] ?? ""),
      });
    } else if (fence.test(line)) {
      const code = [];
      while (index < lines.length && !fence.test((lines[index] ?? "").trim()))
        code.push(lines[index++] ?? "");
      if (index < lines.length) index++;
      blocks.push({ type: "code", text: code.join("\n") });
    } else if (bullet) {
      const ordered = bullet[1]?.endsWith(".") ?? false;
      const items = [parseInline(bullet[2] ?? "")];
      for (
        let next = list.exec(lines[index]?.trim() ?? "");
        next && next[1]?.endsWith(".") === ordered;
        next = list.exec(lines[index]?.trim() ?? "")
      ) {
        items.push(parseInline(next[2] ?? ""));
        index++;
      }
      blocks.push({ type: "list", ordered, items });
    } else {
      const paragraph = [line];
      while (index < lines.length) {
        const next = (lines[index] ?? "").trim();
        if (!next || heading.test(next) || list.test(next) || fence.test(next))
          break;
        paragraph.push(next);
        index++;
      }
      blocks.push({
        type: "paragraph",
        inline: parseInline(paragraph.join(" ")),
      });
    }
  }
  return blocks;
}
