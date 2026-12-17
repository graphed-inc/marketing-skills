import { plugin } from "@graphed/cloud-sdk";
import { settings } from "./inputs.js";

export default plugin({
  name: "seo-research",
  version: "0.1.0",
  source: import.meta.url,
  settings,
});
