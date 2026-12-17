import { query } from "@graphed/cloud-sdk";
import { empty } from "../inputs.js";
import { keywordEstimate } from "../estimate.js";
export default query({ input: empty }, async () => keywordEstimate());
