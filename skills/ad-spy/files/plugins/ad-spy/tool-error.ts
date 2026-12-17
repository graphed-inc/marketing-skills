import { z } from "zod";
import { formatCredits, microsPerCredit } from "./ai-cost.js";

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

const deliveryReceipt = z.object({
  // The workflow boundary may restore the receipt as a plain object or Error.
  name: z.enum(["ToolResultTooLargeError", "Error"]).optional(),
  run: z.string().min(1),
  billedMicros: z.number().nonnegative().nullable(),
});

export function deliveryFailure(
  error: Error | object | string | number | boolean | null | undefined,
) {
  const parsed = deliveryReceipt.safeParse(error);
  if (!parsed.success) return null;
  const { run, billedMicros } = parsed.data;
  return {
    receipt: { run, billedMicros },
    message: (tool: string) => {
      const charge =
        billedMicros === null
          ? "billed credits unavailable"
          : `billed ${formatCredits(billedMicros / microsPerCredit)} credits`;
      return `The ${tool} result was too large to deliver (run ${run}, ${charge}). Request fewer rows and retry.`;
    },
  };
}

export function deliveryFailureForWarning(error: object | null, tool: string) {
  return deliveryFailure(error)?.message(tool);
}
