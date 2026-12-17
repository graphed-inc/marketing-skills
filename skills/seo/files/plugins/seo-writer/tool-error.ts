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

const oversizedResult = z.object({
  name: z.literal("ToolResultTooLargeError"),
  run: z.string().min(1),
  billedMicros: z.number().nonnegative().nullable(),
});

export function oversizedToolResult(error: object | null | undefined) {
  return oversizedResult.safeParse(error).data;
}
