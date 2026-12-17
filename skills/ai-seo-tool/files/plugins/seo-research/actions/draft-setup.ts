import { action } from "@graphed/cloud-sdk";
import { draftSetupInput } from "../setup.js";
import { draftSetup } from "../workflows/setup-draft.js";

export default action({ input: draftSetupInput, confirm: true }, draftSetup);
