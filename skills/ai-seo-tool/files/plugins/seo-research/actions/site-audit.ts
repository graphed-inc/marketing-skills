import { action } from "@graphed/cloud-sdk";
import { auditInput } from "../audit.js";
import { siteAudit } from "../workflows/site-audit.js";

export default action(
  {
    input: auditInput,
    confirm: true,
    schedule: { cron: "0 7 * * 1", tz: "UTC", input: {} },
  },
  siteAudit,
);
