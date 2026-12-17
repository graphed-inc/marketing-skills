import { action } from "@graphed/cloud-sdk";
import { gapInput } from "../inputs.js";
import { runKeywordGap } from "../workflows/keyword-gap.js";

export default action({ input: gapInput, confirm: true }, runKeywordGap);
