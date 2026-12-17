import { action } from "@graphed/cloud-sdk";
import { overviewInput } from "../inputs.js";
import { siteOverview } from "../workflows/site-overview.js";

export default action({ input: overviewInput, confirm: true }, siteOverview);
