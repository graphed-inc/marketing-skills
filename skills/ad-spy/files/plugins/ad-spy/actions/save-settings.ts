import { action } from "@graphed/cloud-sdk";
import { mutationConcurrency, settings, type Context } from "../inputs.js";
import { updateSettings } from "../setup-storage.js";

export default action(
  { input: settings, concurrency: mutationConcurrency },
  (input, ctx: Context) => updateSettings(ctx, input),
);
