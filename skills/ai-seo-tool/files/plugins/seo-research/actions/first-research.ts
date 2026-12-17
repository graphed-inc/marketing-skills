import { action } from "@graphed/cloud-sdk";
import { researchRunInput } from "../setup.js";
import { firstResearch } from "../workflows/first-research.js";

export default action(
  { input: researchRunInput, confirm: true },
  firstResearch,
);
