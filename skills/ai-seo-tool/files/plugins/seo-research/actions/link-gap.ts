import { action } from "@graphed/cloud-sdk";
import { linkGapInput } from "../inputs.js";
import { runLinkGap } from "../workflows/link-gap.js";

export default action({ input: linkGapInput, confirm: true }, runLinkGap);
