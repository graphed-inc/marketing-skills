import { action } from "@graphed/cloud-sdk";
import { removePromptsInput } from "../inputs.js";
import { removePrompts } from "../workflows/remove-prompts.js";

export default action({ input: removePromptsInput }, removePrompts);
