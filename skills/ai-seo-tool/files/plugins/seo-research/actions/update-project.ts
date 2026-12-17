import { action } from "@graphed/cloud-sdk";
import { updateProjectInput } from "../inputs.js";
import { updateProjectWorkflow } from "../workflows/update-project.js";

export default action({ input: updateProjectInput }, updateProjectWorkflow);
