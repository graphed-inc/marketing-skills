import { action } from "@graphed/cloud-sdk";
import type { AiSearchContext } from "../inputs.js";
import { setupUpdate } from "../setup.js";
import { saveSetup } from "../setup-storage.js";

export default action({ input: setupUpdate }, (input, ctx: AiSearchContext) =>
  saveSetup(ctx.sql, ctx.settings, input),
);
