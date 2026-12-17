import { action } from "@graphed/cloud-sdk";
import { empty } from "../inputs.js";
import { platformExplanation } from "../settings-shared.js";

export default action({ input: empty, confirm: true }, async () => {
  throw new Error(platformExplanation);
});
