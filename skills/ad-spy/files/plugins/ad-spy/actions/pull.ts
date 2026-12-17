import { action } from "@graphed/cloud-sdk";
import { confirmed, mutationConcurrency } from "../inputs.js";
import { runPull } from "../workflows/pull.js";

export default action(
  { input: confirmed, confirm: true, concurrency: mutationConcurrency },
  runPull,
);
