import { action } from "@graphed/cloud-sdk";
import { keywordPromptsInput } from "../setup.js";
import { keywordPrompts } from "../workflows/keyword-prompts.js";

export default action(
  { input: keywordPromptsInput, confirm: true },
  keywordPrompts,
);
