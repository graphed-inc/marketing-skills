import { z } from "zod";
import { microsPerCredit } from "./ai-cost.js";

const runReference = z.object({
  run: z.string().min(1).optional(),
  toolRunId: z.string().min(1).optional(),
  runId: z.string().startsWith("trn_").optional(),
});

function toolRunFromError(error: Error | object | null | undefined) {
  const parsed = runReference.safeParse(error);
  if (!parsed.success) return null;
  return parsed.data.run ?? parsed.data.toolRunId ?? parsed.data.runId ?? null;
}

const oversizedResult = z.object({
  name: z.literal("ToolResultTooLargeError"),
  run: z.string().min(1),
  billedMicros: z.number().nonnegative().nullable(),
});

export function readOversizedResult(error: Error | object | null | undefined) {
  const parsed = oversizedResult.safeParse(error);
  return parsed.success ? parsed.data : undefined;
}

// Workflow DevKit preserves the error name but drops custom Error fields.
export async function preserveToolResult<T>(invoke: () => Promise<T>) {
  try {
    return { ok: true as const, value: await invoke() };
  } catch (error) {
    const receipt = readOversizedResult(
      typeof error === "object" ? error : undefined,
    );
    if (!receipt) throw error;
    return { ok: false as const, error: receipt };
  }
}

export function unwrapToolResult<T>(
  result: Awaited<ReturnType<typeof preserveToolResult<T>>>,
) {
  if (!result.ok) throw result.error;
  return result.value;
}

export function readToolError(
  error: Error | object | null | undefined,
  tool: string,
  fallback: string,
) {
  const oversized = readOversizedResult(error);
  if (!oversized) {
    return {
      run: toolRunFromError(error),
      billedMicros: null,
      message: fallback,
    };
  }
  const { run, billedMicros } = oversized;
  const billing =
    billedMicros === null
      ? "billing pending"
      : `billed ${(billedMicros / microsPerCredit).toLocaleString("en-US", { maximumFractionDigits: 6 })} credits`;
  return {
    run,
    billedMicros,
    message: `The ${tool} result was too large to deliver (run ${run}, ${billing}). Request fewer rows and retry.`,
  };
}
