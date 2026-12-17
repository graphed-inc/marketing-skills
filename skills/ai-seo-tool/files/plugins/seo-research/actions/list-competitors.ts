import { action } from "@graphed/cloud-sdk";
import { listInput } from "../lists.js";
import { discoverListCompetitors } from "../workflows/list-research.js";

export default action(
  { input: listInput, confirm: true },
  discoverListCompetitors,
);
