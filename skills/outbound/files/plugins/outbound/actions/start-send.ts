import { action } from "@graphed/cloud-sdk";
import { concurrency, sendInput } from "../inputs.js";
import { sendWorkflow } from "../workflows/send.js";

export default action(
  { input: sendInput, concurrency, confirm: true },
  sendWorkflow,
);
