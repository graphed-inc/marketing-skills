import { action } from "@graphed/cloud-sdk";
import { keywordInput } from "../inputs.js";
import { keywordResearch } from "../workflows/keyword-research.js";

export default action({ input: keywordInput, confirm: true }, keywordResearch);
