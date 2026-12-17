import { action } from "@graphed/cloud-sdk";
import { listInput } from "../lists.js";
import { deleteListWorkflow } from "../workflows/delete-list.js";

export default action({ input: listInput, confirm: true }, deleteListWorkflow);
