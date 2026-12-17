import { progress } from "@graphed/cloud-sdk";
import type { serpInput } from "../inputs.js";
import type { z } from "zod";
import { readProject } from "./settings.js";
import { cachedToolCall } from "./paid-tools.js";
import { saveReport } from "./storage.js";
import { configuredMarket } from "../market.js";
import { checkSerp } from "../serp.js";
import { researchTools } from "../tool-results.js";
import { reconcileBilling } from "./reconcile-billing.js";

export async function serpCheck(request: z.output<typeof serpInput>) {
  "use workflow";
  try {
    const settings = await readProject(request.projectId);
    const input = {
      ...request,
      ...configuredMarket(request, settings),
      domain: settings.domain,
    };
    const research = researchTools((tool, params) =>
      cachedToolCall(request.projectId, tool, params),
    );
    await progress({ message: "Reading search results and page-one backlinks" });
    return await saveReport("serp-check", input, {
      ...(await checkSerp(research, input)),
      usage: research.usage,
    });
  } finally {
    await reconcileBilling();
  }
}
