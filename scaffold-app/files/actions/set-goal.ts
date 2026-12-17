import { action } from "@graphed/cloud-sdk";
import { goalSchema } from "../shared/dashboard";
// Demonstrates validation and an action response; add a table to persist goals.
export default action({ input: goalSchema }, async (input) => ({
  message: `Goal “${input.name}” set to $${input.target.toLocaleString("en-US")}.`,
}));
