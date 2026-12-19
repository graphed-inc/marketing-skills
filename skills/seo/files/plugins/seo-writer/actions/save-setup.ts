import { action } from "@graphed/cloud-sdk";
import type { WriterContext } from "../inputs.js";
import { setupUpdate } from "../setup.js";
import { saveSetup } from "../setup-storage.js";

export default action({ input: setupUpdate }, (input, ctx: WriterContext) =>
  saveSetup(ctx.sql, ctx.settings, input, ctx.tools.warehouse),
);
