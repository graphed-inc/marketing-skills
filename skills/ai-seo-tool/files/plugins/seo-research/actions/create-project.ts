import { action } from "@graphed/cloud-sdk";
import { createProjectInput } from "../inputs.js";
import { createProjectWorkflow } from "../workflows/create-project.js";

export default action({ input: createProjectInput }, createProjectWorkflow);
