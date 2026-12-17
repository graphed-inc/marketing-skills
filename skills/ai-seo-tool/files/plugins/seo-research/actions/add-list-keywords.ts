import { action } from "@graphed/cloud-sdk";
import { listKeywordsInput } from "../lists.js";
import { addListKeywordsWorkflow } from "../workflows/add-list-keywords.js";

export default action({ input: listKeywordsInput }, addListKeywordsWorkflow);
