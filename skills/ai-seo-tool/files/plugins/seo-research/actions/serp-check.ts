import { action } from "@graphed/cloud-sdk";
import { serpInput } from "../inputs.js";
import { serpCheck } from "../workflows/serp-check.js";

export default action({ input: serpInput }, serpCheck);
