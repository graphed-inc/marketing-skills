import { drizzle } from "drizzle-orm/pg-proxy";
import { expect, it } from "vitest";
import usage from "../queries/usage.js";
import { summarizeUsage } from "../usage.js";

it("reports billed credits per suggestion run and in total", () => {
  expect(
    summarizeUsage([
      {
        runId: "run_2",
        attempt: "b",
        model: "openai/gpt-4o-mini",
        billedMicros: 3_230,
        estimated: false,
        calledAt: "2026-12-13T05:00:00Z",
      },
      {
        runId: "run_1",
        attempt: "a",
        model: "openai/gpt-4o-mini",
        billedMicros: 1_000,
        estimated: true,
        calledAt: "2026-12-12T05:00:00Z",
      },
    ]),
  ).toEqual({
    credits: 0.423,
    billedCredits: 0.323,
    estimatedCredits: 0.1,
    calls: [
      {
        runId: "run_2",
        attempt: "b",
        model: "openai/gpt-4o-mini",
        credits: 0.323,
        estimated: false,
        calledAt: "2026-12-13T05:00:00Z",
      },
      {
        runId: "run_1",
        attempt: "a",
        model: "openai/gpt-4o-mini",
        credits: 0.1,
        estimated: true,
        calledAt: "2026-12-12T05:00:00Z",
      },
    ],
  });
});

it("reports zero for no runs", () => {
  expect(summarizeUsage([])).toEqual({
    credits: 0,
    billedCredits: 0,
    estimatedCredits: 0,
    calls: [],
  });
});

it("totals every charge in the period, not only the listed runs", async () => {
  const charges = Array.from({ length: 620 }, (_, index) => ({
    runId: `run_${index}`,
    billedMicros: 10_000,
    estimated: index % 2 === 1,
  }));
  const db = drizzle(async (text, params) => {
    if (text.includes("sum("))
      return {
        rows: [false, true].map((estimated) => [
          estimated,
          String(
            charges
              .filter((charge) => charge.estimated === estimated)
              .reduce((total, { billedMicros }) => total + billedMicros, 0),
          ),
        ]),
      };
    const limit = Number(params.at(-1));
    return {
      rows: charges
        .slice(0, limit)
        .map(({ runId, billedMicros, estimated }) => [
          runId,
          "attempt",
          "openai/gpt-4o-mini",
          billedMicros,
          estimated,
          "2026-12-13T05:00:00Z",
        ]),
    };
  });
  const result = await usage.invoke({ days: 30 }, { db });
  expect(result).toMatchObject({
    credits: 620,
    billedCredits: 310,
    estimatedCredits: 310,
  });
  expect(result.calls).toHaveLength(500);
});
