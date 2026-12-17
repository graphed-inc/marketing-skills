import type { AdsMutate, AdsMutateResult, AdsWriter } from "./ads-writer.js";
import type { Proposal } from "./domain-shared.js";
import { buildMutate, guardProposal, type GuardState } from "./proposals.js";
import { platformExplanation, type Settings } from "./settings-shared.js";

export type ApplyOutcome = { id: string } & (
  | { status: "blocked-by-guard"; guard: string; mutation?: undefined }
  | {
      status: "applied" | "failed";
      guard: null;
      mutation: { request: AdsMutate; response: AdsMutateResult };
    }
);

export async function applyBatch(
  config: Settings,
  approved: Proposal[],
  state: GuardState,
  writer: AdsWriter,
  record: (outcome: ApplyOutcome) => Promise<void>,
) {
  if (!config.writes.enabled) return { ok: false, reason: platformExplanation };
  const current = { ...state };
  for (const { id, change, status } of approved) {
    if (status !== "approved") continue;
    const guard = guardProposal(config, change, current);
    if (guard) {
      await record({ id, status: "blocked-by-guard", guard });
      continue;
    }
    const request = buildMutate(config, change);
    const response = await writer.apply(request).catch((error: Error) => ({
      ok: false as const,
      reason:
        error instanceof Error ? error.message.slice(0, 300) : "Writer failed",
    }));
    await record({
      id,
      status: response.ok ? "applied" : "failed",
      guard: null,
      mutation: { request, response },
    });
    current.attempts = (current.attempts ?? 0) + 1;
    current.operations =
      (current.operations ?? 0) + request.mutateOperations.length;
    if (change.kind === "negative" || change.kind === "promote")
      current.negatives++;
    if (change.kind === "budget") current.budgets++;
    if (response.ok && change.kind === "pause")
      current.groups = current.groups?.filter(
        ({ adGroupId }) => adGroupId !== change.adGroupId,
      );
  }
  return { ok: true };
}
