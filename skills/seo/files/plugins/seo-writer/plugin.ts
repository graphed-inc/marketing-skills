import { plugin } from "@graphed/cloud-sdk";
import { settings } from "./inputs.js";

export default plugin({
  name: "seo-writer",
  version: "0.1.0",
  source: import.meta.url,
  dependsOn: ["seo-research"],
  settings,
});
