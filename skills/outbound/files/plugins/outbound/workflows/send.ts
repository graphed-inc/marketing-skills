import { withStepContext, type StepContext } from "@graphed/cloud-sdk";
import { getStepMetadata, sleep } from "workflow";
import type { SendOrigin } from "../guards.js";
import type { sendInput } from "../inputs.js";
import type { Settings } from "../settings-shared.js";
import { claimSend, sendStore } from "../send-storage.js";
import { executeSend } from "../sending.js";
import { lockOutbound } from "../storage.js";
import type { z } from "zod";

async function reserveSend(id: string, origin: SendOrigin) {
  "use step";
  return withStepContext(async ({ db, settings }: StepContext<Settings>) => {
    await lockOutbound(db);
    return claimSend(db, settings, id, origin);
  });
}

async function sendReply(attemptKey: string, origin: SendOrigin) {
  "use step";
  const { attempt } = getStepMetadata();
  return withStepContext(
    async ({ db, settings, tools }: StepContext<Settings>) => {
      await lockOutbound(db);
      return executeSend(
        sendStore(db, settings),
        tools.fetch,
        attemptKey,
        origin,
        attempt,
      );
    },
  );
}
// The committed reservation survives a crash between the provider POST and the audit update.
sendReply.maxRetries = 0;

export async function dispatchReply(id: string, origin: SendOrigin) {
  const claim = await reserveSend(id, origin);
  if (!claim.attemptKey) return claim;
  // A durable wait ends Workflow DevKit's optimistic first delivery before the provider call.
  await sleep("1s");
  return sendReply(claim.attemptKey, origin);
}

export async function sendWorkflow(input: z.output<typeof sendInput>) {
  "use workflow";
  if (input.confirmed !== true) throw new Error("Confirm this delivery first.");
  return dispatchReply(input.id, "human");
}
