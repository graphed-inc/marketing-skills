import { microsPerCredit } from "./ai-cost.js";

export type ToolCallRow = {
  runId: string;
  attempt: string;
  model: string;
  billedMicros: number;
  estimated: boolean;
  calledAt: string;
};

const credits = (micros: number) => micros / microsPerCredit;

type Charge = Pick<ToolCallRow, "billedMicros" | "estimated">;

/** Billed credits for suggestion runs; `estimated` rows had no billed amount.
 *  Pass `charges` when `rows` lists only some of the runs in the period. */
export function summarizeUsage(rows: ToolCallRow[], charges: Charge[] = rows) {
  const total = (estimated: boolean) =>
    charges
      .filter((row) => row.estimated === estimated)
      .reduce((sum, row) => sum + row.billedMicros, 0);
  const billed = total(false);
  const estimated = total(true);
  return {
    credits: credits(billed + estimated),
    billedCredits: credits(billed),
    estimatedCredits: credits(estimated),
    calls: rows.map(({ billedMicros, ...row }) => ({
      runId: row.runId,
      attempt: row.attempt,
      model: row.model,
      credits: credits(billedMicros),
      estimated: row.estimated,
      calledAt: row.calledAt,
    })),
  };
}
