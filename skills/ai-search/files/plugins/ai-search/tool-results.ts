import type { WarehouseRow, WarehouseValue } from "@graphed/cloud-sdk";

export function record(value: WarehouseValue | undefined): WarehouseRow {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value
    : {};
}

export function records(value: WarehouseValue | undefined): WarehouseRow[] {
  return Array.isArray(value) ? value.map(record) : [];
}

export function string(value: WarehouseValue | undefined) {
  return typeof value === "string" ? value : null;
}

export function number(value: WarehouseValue | undefined) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function dataForSeo(output: WarehouseValue) {
  const envelope = record(output);
  const [task] = records(envelope.tasks);
  const status = number(task?.status_code) ?? number(envelope.status_code);
  if (!task || (status !== null && status >= 40000)) {
    throw new Error(
      string(task?.status_message) ??
        string(envelope.status_message) ??
        "Invalid DataForSEO response",
    );
  }
  return records(task.result)[0] ?? {};
}

function normalize(value: WarehouseValue): WarehouseValue {
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, entry]) => [key, normalize(entry)]),
    );
  }
  return value;
}

export function cacheKey(tool: string, input: WarehouseRow) {
  return JSON.stringify([tool, normalize(input)]);
}
