import { action } from "@graphed/cloud-sdk";
import { listCompetitorsInput } from "../lists.js";
import { attachListCompetitorsWorkflow } from "../workflows/attach-list-competitors.js";

export default action(
  { input: listCompetitorsInput },
  attachListCompetitorsWorkflow,
);
