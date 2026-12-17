import { action } from "@graphed/cloud-sdk";
import { concurrency, researchInput } from "../inputs.js";
import { runResearch } from "../workflows/research.js";

export default action(
  { input: researchInput, confirm: true, concurrency },
  runResearch,
);
