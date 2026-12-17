import { action } from "@graphed/cloud-sdk";
import { draftBrandInput } from "../setup.js";
import { draftBrand } from "../workflows/setup-draft.js";

export default action({ input: draftBrandInput, confirm: true }, draftBrand);
