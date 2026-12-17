import { action } from "@graphed/cloud-sdk";
import { researchInput, mutationConcurrency } from "../inputs.js";
import { runResearch } from "../workflows/research.js";

export default action(
  { input: researchInput, confirm: true, concurrency: mutationConcurrency },
  runResearch,
);
