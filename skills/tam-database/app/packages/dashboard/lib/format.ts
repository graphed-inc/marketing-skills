import { FIELD_BY_KEY } from "@app/core/tam/fields";
import type { Provenance } from "@app/core/db/types";

export function usd(v: string | number | null | undefined): string {
  if (v === null || v === undefined || v === "") return "—";
  const n = Number(v);
  if (n >= 1e9) return `$${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `$${Math.round(n / 1e3)}K`;
  return `$${n.toFixed(0)}`;
}

/** Rounded to the nearest thousand: 12,345 → "12K", 1,234,567 → "1,235K"; under 500 → "<1K". */
export function thousands(v: string | number | null | undefined): string {
  if (v === null || v === undefined || v === "") return "—";
  const n = Number(v);
  return n < 500 ? "<1K" : `${Math.round(n / 1000).toLocaleString("en-US")}K`;
}

export function day(v: Date | string | null | undefined): string {
  if (!v) return "—";
  const d = typeof v === "string" ? new Date(v) : v;
  return Number.isNaN(d.getTime()) ? String(v) : d.toISOString().slice(0, 10);
}

export function display(v: unknown): string {
  if (v === null || v === undefined || v === "") return "—";
  if (v instanceof Date) return day(v);
  if (Array.isArray(v)) return v.join(", ");
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

/** Is this field's current value past its freshness window? */
export function isStale(fieldKey: string, prov: Provenance | undefined, now = Date.now()): boolean {
  const f = FIELD_BY_KEY.get(fieldKey);
  if (!f?.freshnessDays || !prov) return false;
  return now - Date.parse(prov.at) > f.freshnessDays * 86400000;
}

export function basisLabel(basis: string | undefined): string {
  switch (basis) {
    case "event": return "event date";
    case "source_reported": return "reported by source as of";
    case "observed": return "observed";
    default: return basis ?? "";
  }
}

// Lives in utils.ts so client components can use it without pulling in @app/core (which reads files).
export { selectClass } from "./utils";
