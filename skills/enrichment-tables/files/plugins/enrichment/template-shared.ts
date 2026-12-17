import { z } from "zod";
import { objectValue, type Json, type JsonObject } from "./model-shared.js";

const TOKEN = /\{\{\s*([^{}]+?)\s*\}\}/g;

export type RowContext = Map<string, { display?: Json; value?: Json }>;

export function tokens(text: Json | undefined): string[] {
  return [...String(text ?? "").matchAll(TOKEN)].flatMap((match) =>
    match[1] ? [match[1]] : [],
  );
}

function strings(value: Json): string[] {
  if (typeof value === "string") return [value];
  if (value && typeof value === "object")
    return Object.values(value).flatMap(strings);
  return [];
}

// Column names can contain dots. Prefer the longest matching name.
export function resolveToken(token: string, names: string[]) {
  let best = "";
  for (const name of names)
    if (
      name.length > best.length &&
      (token === name || token.startsWith(name + "."))
    )
      best = name;
  return best ? { name: best, path: token.slice(best.length + 1) } : null;
}

export function deps(config: Json, names: string[]) {
  const dependencies = new Set<string>();
  for (const text of strings(config)) {
    for (const token of tokens(text)) {
      const ref = resolveToken(token, names);
      if (ref) dependencies.add(ref.name);
    }
  }
  return [...dependencies];
}

export function parseJson(text: string): Json | undefined {
  try {
    return z.json().parse(JSON.parse(text));
  } catch {
    return undefined;
  }
}

export function getPath(
  value: Json | undefined,
  path: string,
): Json | undefined {
  if (!path) return value;
  const parts = path.startsWith("/")
    ? path
        .slice(1)
        .split("/")
        .map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"))
    : path
        .replace(/\[(\d+)\]/g, ".$1")
        .split(".")
        .filter(Boolean);
  let current = value;
  for (const part of parts) {
    if (typeof current === "string") current = parseJson(current);
    if (Array.isArray(current)) {
      current = /^(0|[1-9]\d*)$/.test(part) ? current[Number(part)] : undefined;
    } else {
      const record: JsonObject | undefined = objectValue(current);
      current =
        record && Object.hasOwn(record, part) ? record[part] : undefined;
    }
  }
  return current;
}

export function display(value: Json | undefined, max = 500): string {
  if (value == null) return "";
  if (typeof value !== "object") return String(value).slice(0, max);
  if (Array.isArray(value)) {
    if (!value.length) return "";
    if (value.every((item) => item == null || typeof item !== "object"))
      return value
        .filter((item) => item != null)
        .join(", ")
        .slice(0, max);
    return `${value.length} item${value.length === 1 ? "" : "s"}`;
  }
  return Object.entries(value)
    .slice(0, 4)
    .map(([key, item]) => `${key}: ${scalar(item)}`)
    .join(" · ")
    .slice(0, max);
}

function scalar(value: Json) {
  if (Array.isArray(value)) return `[${value.length}]`;
  return value && typeof value === "object" ? "{…}" : String(value ?? "");
}

export function isEmpty(value: Json | undefined) {
  return (
    value == null ||
    value === "" ||
    (typeof value === "object" && !Object.keys(value).length)
  );
}

export function lookup(token: string, ctx: RowContext): Json | undefined {
  const ref = resolveToken(token, [...ctx.keys()]);
  if (!ref) return undefined;
  const cell = ctx.get(ref.name);
  if (!cell) return undefined;
  return ref.path ? getPath(cell.value, ref.path) : (cell.display ?? "");
}

export function render(
  text: string,
  ctx: RowContext,
  missing: string[] = [],
): string {
  return text.replace(TOKEN, (_match: string, token: string) => {
    const value = lookup(token, ctx);
    if (isEmpty(value)) {
      missing.push(token);
      return "";
    }
    return typeof value === "object" ? JSON.stringify(value) : String(value);
  });
}

export function renderDeep(
  value: Json,
  ctx: RowContext,
  missing: string[] = [],
): Json | undefined {
  if (typeof value === "string") {
    const only = value.match(/^\s*\{\{\s*([^{}]+?)\s*\}\}\s*$/);
    if (only?.[1]) {
      const found = lookup(only[1], ctx);
      if (isEmpty(found)) {
        missing.push(only[1]);
        return undefined;
      }
      if (typeof found === "string" && /^[\[{]/.test(found.trim()))
        return parseJson(found) ?? found;
      return found;
    }
    return render(value, ctx, missing) || undefined;
  }
  if (Array.isArray(value))
    return value
      .map((item) => renderDeep(item, ctx, missing))
      .filter((item) => item !== undefined);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).flatMap(([key, item]) => {
        const rendered = renderDeep(item, ctx, missing);
        return rendered === undefined ? [] : [[key, rendered]];
      }),
    );
  }
  return value;
}

export function renameTokens(
  value: Json,
  oldName: string,
  newName: string,
  names: string[],
): Json {
  if (typeof value === "string") {
    return value.replace(TOKEN, (match: string, token: string) => {
      const ref = resolveToken(token, names);
      return ref?.name === oldName
        ? `{{${newName}${ref.path ? "." + ref.path : ""}}}`
        : match;
    });
  }
  if (Array.isArray(value))
    return value.map((item) => renameTokens(item, oldName, newName, names));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        renameTokens(item, oldName, newName, names),
      ]),
    );
  return value;
}

export function leafPaths(
  value: Json,
  parents: string[] = [],
  out: { path: string; label: string; value: Json }[] = [],
) {
  if (parents.length && out.length < 400) {
    const label = parents.join(".");
    const path = parents.some((part) => !part || /[.\[\]/]/.test(part))
      ? "/" +
        parents
          .map((part) => part.replaceAll("~", "~0").replaceAll("/", "~1"))
          .join("/")
      : label;
    out.push({ path, label, value });
  }
  if (value && typeof value === "object" && parents.length < 12)
    for (const [key, item] of Object.entries(value)) {
      if (out.length >= 400) break;
      leafPaths(item, [...parents, key], out);
    }
  return out;
}

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  text = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char !== '"') field += char;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\r" || char === "\n") {
      if (char === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      field = "";
      row = [];
    } else field += char;
  }
  if (quoted) throw new Error("Close the quoted CSV field before importing.");
  if (field || row.length) rows.push([...row, field]);
  return rows.filter((entry) => entry.some((value) => value !== ""));
}

export function toCsv(rows: (Json | undefined)[][]) {
  const escape = (value: Json | undefined) => {
    const text =
      typeof value === "object" && value !== null
        ? JSON.stringify(value)
        : String(value ?? "");
    return /[",\n\r]/.test(text)
      ? '"' + text.replaceAll('"', '""') + '"'
      : text;
  };
  return rows.map((row) => row.map(escape).join(",")).join("\n") + "\n";
}
