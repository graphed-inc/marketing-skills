import { action } from "@graphed/cloud-sdk";
import { createListInput } from "../lists.js";
import { createListWorkflow } from "../workflows/create-list.js";

export default action({ input: createListInput }, createListWorkflow);
