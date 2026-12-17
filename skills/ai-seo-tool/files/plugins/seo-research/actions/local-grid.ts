import { action } from "@graphed/cloud-sdk";
import { localGridInput } from "../local-grid.js";
import { localGrid } from "../workflows/local-grid.js";

export default action({ input: localGridInput, confirm: true }, localGrid);
