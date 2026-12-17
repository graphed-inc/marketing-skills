export const scheduledRankRequestCap = 500;

export type RankObservation = { day: string; position: number | null };

export function rankMover(history: RankObservation[], days: number) {
  const sorted = [...history].sort((a, b) => b.day.localeCompare(a.day));
  const latest = sorted[0];
  if (!latest)
    return { latest: null, previous: null, ...rankChange(null, null) };

  const day = new Date(`${latest.day}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - days);
  const before = day.toISOString().slice(0, 10);
  const previous = sorted.find((row) => row.day <= before) ?? null;
  return { latest, previous, ...rankChange(latest, previous) };
}

export function rankChange(
  latest: RankObservation | null,
  previous: RankObservation | null,
) {
  if (!latest) return { change: null, status: "unchecked" };
  if (!previous)
    return { change: null, status: "no-baseline" };
  if (latest.position === null && previous.position === null) {
    return { change: null, status: "unranked" };
  }
  if (latest.position === null)
    return { change: null, status: "lost" };
  if (previous.position === null)
    return { change: null, status: "entered" };
  const change = previous.position - latest.position;
  return {
    change,
    status: change > 0 ? "up" : change < 0 ? "down" : "same",
  };
}
