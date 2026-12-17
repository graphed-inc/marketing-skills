import { plugin } from "@graphed/cloud-sdk";
import { settings } from "./settings-shared.js";

export default plugin({
  name: "enrichment",
  version: "0.1.0",
  source: import.meta.url,
  settings,
});
