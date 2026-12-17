import type { Column } from "./inputs.js";

function scalarType(type: string): string {
  const wrapper = /^(?:Nullable|LowCardinality)\((.+)\)$/.exec(type)?.[1];
  return wrapper ? scalarType(wrapper) : type;
}

export function classifyColumn(name: string, type: string): Column {
  const scalar = scalarType(type);
  if (/^DateTime(?:64)?(?:\(|$)/.test(scalar))
    return { name, type, kind: "datetime" };
  if (/^Date(?:32)?$/.test(scalar)) return { name, type, kind: "date" };
  if (/(^id$|_id$)/i.test(name)) return { name, type, kind: "identifier" };
  if (/^(?:(?:U?Int|Float)\d+|Decimal(?:32|64|128|256)?\(.+\))$/.test(scalar))
    return { name, type, kind: "measure" };
  return {
    name,
    type,
    kind: /^(?:String|FixedString\(\d+\))$/.test(scalar) ? "string" : "other",
  };
}

export function canGroup({ type }: Column) {
  return /^(?:Date|U?Int|Float|Decimal|String$|FixedString\(|UUID$|IPv[46]$|Enum[0-9]+\(|Bool$)/.test(
    scalarType(type),
  );
}

const minorUnitName =
  /^(?:amount(?:_\w+)?|\w+_amount|unit_amount(?:_\w+)?|total|subtotal|fee|net|balance|tax|starting_balance|ending_balance)$/i;

/**
 * Stripe stores money as integers in the currency's minor unit (cents).
 * Returns how to scale a summed column to major units, or null when the
 * column is not a Stripe minor-unit amount.
 */
export function minorUnitMeasure(
  schema: string,
  column: string,
  columns: Column[],
): { currency: string | null } | null {
  if (!/^stripe/i.test(schema) || !minorUnitName.test(column)) return null;
  const measure = columns.find(({ name }) => name === column);
  if (!measure || !/^U?Int\d+$/.test(scalarType(measure.type))) return null;
  const currency = columns.find(
    ({ name, kind }) => name === "currency" && kind === "string",
  );
  return { currency: currency?.name ?? null };
}

/** Stripe's zero-decimal currencies: amounts are already in major units. */
export const zeroDecimalCurrencies = [
  "bif",
  "clp",
  "djf",
  "gnf",
  "jpy",
  "kmf",
  "krw",
  "mga",
  "pyg",
  "rwf",
  "ugx",
  "vnd",
  "vuv",
  "xaf",
  "xof",
  "xpf",
] as const;
