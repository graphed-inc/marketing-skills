import { action } from "@graphed/cloud-sdk";
import { projectInput } from "../inputs.js";
import { deleteProjectWorkflow } from "../workflows/delete-project.js";

export default action(
  { input: projectInput, confirm: true },
  deleteProjectWorkflow,
);
