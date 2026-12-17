import { formatBilledCredits } from "./ai-cost.js";
import { z } from "zod";

const runReference = z.object({
  run: z.string().min(1).optional(),
  toolRunId: z.string().min(1).optional(),
  runId: z.string().startsWith("trn_").optional(),
});

export function toolRunFromError(error: Error | object | null | undefined) {
  const parsed = runReference.safeParse(error);
  if (!parsed.success) return null;
  return parsed.data.run ?? parsed.data.toolRunId ?? parsed.data.runId ?? null;
}

export const oversizedResult = z.object({
  name: z.literal("ToolResultTooLargeError"),
  run: z.string().min(1),
  billedMicros: z.number().nonnegative().nullable(),
});

export function oversizedToolResult(
  tool: string,
  error: Parameters<typeof oversizedResult.safeParse>[0],
) {
  const parsed = oversizedResult.safeParse(error);
  if (!parsed.success) return;
  const { run, billedMicros } = parsed.data;
  const bill =
    billedMicros === null
      ? "billing pending"
      : `billed ${formatBilledCredits(billedMicros)} credits`;
  return {
    run,
    billedMicros,
    message: `The ${tool} result was too large to deliver (run ${run}, ${bill}). Request fewer rows and retry.`,
  };
}
