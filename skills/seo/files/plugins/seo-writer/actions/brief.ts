import { action } from "@graphed/cloud-sdk";
import { paidItem } from "../inputs.js";
import { runBrief } from "../workflows/writer.js";

export default action({ input: paidItem, confirm: true }, runBrief);
