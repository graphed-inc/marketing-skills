import { ADAPTERS } from "./adapters";

// Compares the adapters' coded list prices with the live Graphed catalog.
// A changed price blocks new plans until the adapter is updated and re-approved.

interface Describer { describe(tool: string): Promise<unknown> }

export async function checkPrices(tools: Describer) {
  const out: { adapter: string; toolId: string; codedUsd: number; liveUsd: number | null; liveText: string | null; changed: boolean }[] = [];
  for (const a of ADAPTERS) {
    let liveText: string | null = null;
    try {
      // SDK describe() returns the catalog detail itself ({ id, provider, cost, ... }).
      const d = (await tools.describe(a.toolId)) as { cost?: string | null; tools?: { id: string; cost?: string | null }[] };
      liveText = d.cost ?? d.tools?.find((t) => t.id === a.toolId)?.cost ?? d.tools?.[0]?.cost ?? null;
    } catch (e) {
      liveText = `error: ${(e as Error).message}`;
    }
    const credits = liveText ? Number(/([\d.]+)\s*credits?/i.exec(liveText)?.[1]) : NaN;
    const liveUsd = Number.isFinite(credits) ? credits / 100 : null;
    out.push({ adapter: a.key, toolId: a.toolId, codedUsd: a.unitUsd, liveUsd, liveText, changed: liveUsd === null || Math.abs(liveUsd - a.unitUsd) > 1e-6 });
  }
  return out;
}
