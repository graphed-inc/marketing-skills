import { action } from "@graphed/cloud-sdk";
import { pausePromptInput } from "../inputs.js";
import { pausePrompt } from "../workflows/pause-prompt.js";

export default action({ input: pausePromptInput }, pausePrompt);
