import { action } from "@graphed/cloud-sdk";
import { id, itemInput } from "../inputs.js";
import { runPush } from "../workflows/writer.js";

export default action(
  { input: itemInput.extend({ draftId: id.optional() }), confirm: true },
  runPush,
);
