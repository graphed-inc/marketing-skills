import { action } from "@graphed/cloud-sdk";
import { createProjectInput } from "../inputs.js";
import { createProject } from "../workflows/create-project.js";

export default action({ input: createProjectInput }, createProject);
