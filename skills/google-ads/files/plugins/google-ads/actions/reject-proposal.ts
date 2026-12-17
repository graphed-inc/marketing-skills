import { action } from "@graphed/cloud-sdk";
import { decide } from "../decisions.js";
import { decision, type WriteContext } from "../inputs.js";

export default action({ input: decision }, ({ id }, ctx: WriteContext) =>
  decide(id, "rejected", ctx),
);
