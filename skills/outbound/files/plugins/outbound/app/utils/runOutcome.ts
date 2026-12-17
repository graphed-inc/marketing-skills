import { z } from "zod";

export function isOutcomeUnknown(error: Error): boolean {
  return (
    error instanceof TypeError ||
    error instanceof SyntaxError ||
    error instanceof z.ZodError ||
    error.name === "AbortError" ||
    error.name === "TimeoutError" ||
    /^App RPC failed \(HTTP \d+\)$/.test(error.message) ||
    error.message === "Invalid App call location" ||
    error.message === "Missing App call ID"
  );
}
