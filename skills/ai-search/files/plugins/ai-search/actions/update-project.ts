import { action } from "@graphed/cloud-sdk";
import { updateProjectInput } from "../inputs.js";
import { updateProject } from "../workflows/update-project.js";

export default action({ input: updateProjectInput }, updateProject);
