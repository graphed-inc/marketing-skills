import { z } from "zod";
import { refreshLeaseMs } from "../../inputs";

const refreshResult = z.union([
  z.object({ refreshed: z.literal(true) }),
  z.object({ inFlight: z.literal(true), asOf: z.iso.datetime().optional() }),
]);

export async function refreshProjection(
  call: () => Promise<z.output<ReturnType<typeof z.json>>>,
  readAsOf: () => Promise<string | undefined>,
  isCurrent: () => boolean,
) {
  const deadline = Date.now() + refreshLeaseMs;
  const result = refreshResult.parse(await call());
  if (!isCurrent()) return;
  if ("refreshed" in result) {
    await readAsOf();
    return;
  }

  let delay = 200;
  while (isCurrent()) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error("The dashboard refresh timed out.");
    await new Promise<void>((resolve) => setTimeout(resolve, Math.min(delay, remaining)));
    if (!isCurrent()) return;
    const asOf = await readAsOf();
    if (asOf && (!result.asOf || Date.parse(asOf) > Date.parse(result.asOf)))
      return;
    delay = Math.min(delay * 2, 5_000);
  }
}
