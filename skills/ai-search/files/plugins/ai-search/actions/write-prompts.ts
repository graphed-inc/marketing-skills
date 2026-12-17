import { action } from "@graphed/cloud-sdk";
import { writePromptsInput } from "../setup.js";
import { writePrompts } from "../workflows/setup-draft.js";

export default action(
  { input: writePromptsInput, confirm: true },
  writePrompts,
);
