import { calendarWeeks, donutSlices, weekdayTotals } from "./format.js";
import type { BoardConfig } from "./inputs.js";

export type Window = { start: string; end: string };

const dayMs = 86_400_000;

function timestamp(day: string) {
  return Date.parse(`${day}T00:00:00Z`);
}

export function addDays(day: string, offset: number) {
  return new Date(timestamp(day) + offset * dayMs).toISOString().slice(0, 10);
}

export function isDay(day: string) {
  const ms = timestamp(day);
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(day) &&
    day >= "1902-01-01" &&
    day <= "2299-12-31" &&
    Number.isFinite(ms) &&
    addDays(day, 0) === day
  );
}

export function readWindow(
  days: number,
  start?: string,
  end = new Date().toISOString().slice(0, 10),
): Window {
  if (!isDay(end) || (start && (!isDay(start) || start > end)))
    throw new Error("Select a valid date range.");
  const earliest = addDays(end, -365);
  return {
    start: start
      ? start < earliest
        ? earliest
        : start
      : addDays(end, 1 - days),
    end,
  };
}

export function priorWindow(start: string, end: string): Window {
  const span = (timestamp(end) - timestamp(start)) / dayMs + 1;
  return { start: addDays(start, -span), end: addDays(start, -1) };
}

export function boardLayout(config: Pick<BoardConfig, "groupBy">) {
  return config.groupBy ? "A" : "B";
}

export function histogram(values: number[], count = 9) {
  if (!values.length) return [];
  const min = Math.min(...values);
  const max = Math.max(...values);
  if (min === max) return [{ start: min, end: max, count: values.length }];
  const width = (max - min) / count;
  const buckets = Array.from({ length: count }, (_, index) => ({
    start: min + width * index,
    end: index === count - 1 ? max : min + width * (index + 1),
    count: 0,
  }));
  for (const value of values) {
    const bucket =
      buckets[Math.min(count - 1, Math.floor((value - min) / width))];
    if (bucket) bucket.count += 1;
  }
  return buckets;
}

export type Daily = { day: string; value: number };
export type Group = { label: string; value: number };
export type Matrix = Group & { week: string };
export type Hourly = { weekday: number; hour: number; value: number };
export function chartSeries(
  daily: Daily[],
  groups: Group[],
  total: number,
  window: Window,
) {
  const sparkline = daily.map(({ value }) => value);
  const donut = donutSlices(groups, total);
  return {
    sparkline,
    weekday: weekdayTotals(daily),
    calendar: calendarWeeks(daily, window.start, window.end),
    distribution: histogram(sparkline),
    donut:
      donut &&
      donut.reduce((sum, { value }) => sum + value, 0) >
        total + Math.abs(total) * 1e-12
        ? null
        : donut,
  };
}

export type BoardData = Window & { config: BoardConfig } & (
    | { status: "empty" | "unavailable" | "syncing" | "invalid" }
    | {
        status: "ready";
        daily: Daily[];
        total: number;
        previous: number;
        delta: number | null;
        series: ReturnType<typeof chartSeries>;
        groups: Group[];
        matrix: Matrix[];
        hourly: Hourly[];
      }
  );
