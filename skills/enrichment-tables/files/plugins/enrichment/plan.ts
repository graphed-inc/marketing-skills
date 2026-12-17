import { createHash } from "node:crypto";
import type { Cell, Column, Json, Row } from "./model-shared.js";
import { readColumn } from "./config.js";
import { deps, display, type RowContext } from "./template-shared.js";

export type Plan = {
  columns: Column[];
  targets: string[];
  rows: Row[];
  mode: "all" | "empty" | "auto";
  key: string;
};

export function stableHash(value: Json) {
  function sorted(item: Json): Json {
    if (Array.isArray(item)) return item.map(sorted);
    if (item && typeof item === "object")
      return Object.fromEntries(
        Object.entries(item)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([key, value]) => [key, sorted(value)]),
      );
    return item;
  }
  return createHash("sha256")
    .update(JSON.stringify(sorted(value)))
    .digest("hex");
}

const columnNames = (columns: Column[]) => columns.map((column) => column.name);
export function dependencyOrder(columns: Column[], targets: string[]) {
  const ordered = [...columns].sort((a, b) => a.position - b.position);
  const picked = new Set(targets);
  const names = columnNames(ordered);
  for (const column of [...ordered].reverse()) {
    if (!picked.has(column.id)) continue;
    const refs = deps(column.config, names);
    const config = readColumn(column);
    for (const candidate of ordered) {
      if (
        !refs.includes(candidate.name) &&
        !(config.kind === "formula" && config.field?.columnId === candidate.id)
      )
        continue;
      if (candidate.position >= column.position)
        throw new Error(`${column.name} must reference columns to its left.`);
      picked.add(candidate.id);
    }
  }
  return ordered.filter((column) => picked.has(column.id));
}

export function inputHash(column: Column, ctx: RowContext) {
  const references = deps(column.config, [...ctx.keys()]).sort();
  const config = readColumn(column);
  if (config.kind === "formula" && config.field)
    references.push(config.field.columnId);
  return stableHash([
    column.kind,
    column.config,
    references.map((name) => {
      const cell = ctx.get(name);
      return [name, cell?.display ?? null, cell?.value ?? null];
    }),
  ]);
}

export function rowContext(row: Row) {
  return new Map(
    Object.entries(row.input).map(([name, value]) => [
      name,
      { display: display(value), value },
    ]),
  );
}

export function applyCell(ctx: RowContext, column: Column, cell?: Cell) {
  const entry =
    cell?.status === "done"
      ? { display: cell.value, value: cell.result }
      : { display: "", value: null };
  ctx.set(column.name, entry);
  ctx.set(column.id, entry);
}

export function identifyCell(
  row: Row,
  column: Column,
  entries: [string, ReturnType<RowContext["get"]>][],
  planKey: string,
) {
  const ctx: RowContext = new Map(
    entries.flatMap(([name, value]) => (value ? [[name, value]] : [])),
  );
  const hash = inputHash(column, ctx);
  return {
    hash,
    key: stableHash([row.sheetId, column.id, row.id, hash, planKey]),
  };
}
