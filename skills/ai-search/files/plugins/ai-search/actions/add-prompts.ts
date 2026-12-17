import { action } from "@graphed/cloud-sdk";
import { addPromptsInput } from "../inputs.js";
import { addPrompts } from "../workflows/add-prompts.js";

export default action({ input: addPromptsInput }, addPrompts);
