import { z } from "zod";

export type SeoJson = z.output<ReturnType<typeof z.json>>;
export type SeoRow = Record<string, SeoJson>;
export const jsonObject = z.record(z.string(), z.json());

export function asRow(value: SeoJson | undefined): SeoRow {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value
    : {};
}

export function asRows(value: SeoJson | undefined): SeoRow[] {
  return Array.isArray(value)
    ? value.map(asRow).filter((row) => Object.keys(row).length)
    : [];
}

export function numericValue(value: SeoJson | undefined): number {
  return typeof value === "number" ? value : 0;
}

/** A GA4 total, or null when none of the synced reports measure it. */
export function ga4Total(data: SeoRow, total: string): number | null {
  const { unavailable } = data;
  return Array.isArray(unavailable) && unavailable.includes(total)
    ? null
    : numericValue(data[total]);
}

export function displayValue(value: SeoJson | undefined): string {
  if (value == null) return "—";
  if (typeof value === "number")
    return value.toLocaleString("en-US", { maximumFractionDigits: 2 });
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value)) return value.map(displayValue).join(", ");
  if (typeof value === "object")
    return Object.entries(value)
      .map(([key, entry]) => `${humanize(key)}: ${displayValue(entry)}`)
      .join(" · ");
  return value;
}

export function reportDateLabel(timestamp: string): string {
  return new Date(timestamp).toLocaleString("en-US", { timeZone: "UTC" });
}

export function humanize(key: string) {
  const readable = key
    .replace(
      /([a-z0-9])([A-Z])/g,
      (_match, first: string, capital: string) =>
        `${first} ${capital.toLowerCase()}`,
    )
    .replace(/[-_]/g, " ");
  return readable.charAt(0).toUpperCase() + readable.slice(1);
}

export const savedReport = z.object({
  runId: z.string(),
  kind: z.string(),
  completedAt: z.string(),
  status: z.string(),
  result: z.json(),
});
