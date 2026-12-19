import type { SearchEvidence } from "../../inputs.js";

const count = (value: number) =>
  value.toLocaleString("en-US", { maximumFractionDigits: 2 });

export function searchNumbers({
  position,
  impressions,
  clicks,
}: Partial<Pick<SearchEvidence, "position" | "impressions" | "clicks">>) {
  return [
    ...(position == null ? [] : [`Position ${count(position)}`]),
    ...(impressions === undefined ? [] : [`${count(impressions)} impressions`]),
    ...(clicks === undefined ? [] : [`${count(clicks)} clicks`]),
  ];
}

/** Names the source and its dates, such as "Search Console, Nov 13 – Dec 10, 2026". */
export function searchDates({
  from,
  through,
}: Pick<SearchEvidence, "from" | "through">) {
  const format = (date: string, year: boolean) =>
    new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      timeZone: "UTC",
      ...(year ? { year: "numeric" } : {}),
    });
  const sameYear = from.slice(0, 4) === through.slice(0, 4);
  return `Search Console, ${format(from, !sameYear)} – ${format(through, true)}`;
}
