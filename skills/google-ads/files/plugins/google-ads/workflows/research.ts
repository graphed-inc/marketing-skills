import {
  withStepContext,
  type StepContext,
  type WarehouseValue,
} from "@graphed/cloud-sdk";
import { FatalError, getWorkflowMetadata } from "workflow";
import { catalogKeywords } from "../research.js";
import type { Settings } from "../settings-shared.js";
import { readSetup } from "../storage.js";
import { runPaid } from "./paid.js";
import { reconcileBilling } from "./reconcile-billing.js";

async function filter(output: WarehouseValue, target: string) {
  "use step";
  return withStepContext(async (ctx: StepContext<Settings>) => {
    const { config } = await readSetup(ctx.db, ctx.settings);
    return catalogKeywords(output, config, target);
  });
}
export async function runResearch(input: { target: string; attempt: string }) {
  "use workflow";
  try {
    const { target, attempt } = input;
    const result = await runPaid(getWorkflowMetadata().workflowRunId, attempt, {
      kind: "keywords",
      target,
    });
    if (!result.ok) throw new FatalError(result.message);
    return await filter(result.output, target);
  } finally {
    await reconcileBilling();
  }
}
