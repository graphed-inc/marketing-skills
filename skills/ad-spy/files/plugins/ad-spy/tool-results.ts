import type { WarehouseRow, WarehouseValue } from "@graphed/cloud-sdk";

export function record(value: WarehouseValue | undefined): WarehouseRow {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value
    : {};
}

export function array(value: WarehouseValue | undefined) {
  return Array.isArray(value) ? value : [];
}

export function string(value: WarehouseValue | undefined) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function idText(value: WarehouseValue | undefined) {
  return typeof value === "number" && Number.isSafeInteger(value)
    ? String(value)
    : string(value);
}

export function integer(value: WarehouseValue | undefined) {
  const input = idText(value);
  if (!input || !/^\d+$/.test(input)) return null;
  const number = Number(input);
  return Number.isSafeInteger(number) ? number : null;
}

export function httpUrl(value: WarehouseValue | undefined) {
  const text = string(value);
  if (!text || !/^https?:\/\//i.test(text)) return null;
  try {
    const url = new URL(text);
    return !url.username && !url.password ? text : null;
  } catch {
    return null;
  }
}

export function cacheKey(tool: string, input: WarehouseRow) {
  const canonical = (value: WarehouseValue): WarehouseValue => {
    if (Array.isArray(value)) return value.map(canonical);
    if (value !== null && typeof value === "object")
      return Object.fromEntries(
        Object.entries(value)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([key, entry]) => [key, canonical(entry)]),
      );
    return value;
  };
  return JSON.stringify([tool, canonical(input)]);
}
