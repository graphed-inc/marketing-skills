import { withStepContext, type WarehouseValue } from "@graphed/cloud-sdk";
import { z } from "zod";
import { getWorkflowMetadata } from "workflow";
import { lockProject } from "../projects.js";
import { writeReport } from "./storage.js";

export async function crawl(domain: string, maxPages: number) {
  "use step";
  const { crawlSite } = await import("../crawl.js");
  return withStepContext(({ tools }) =>
    crawlSite(domain, maxPages, tools.fetch.public),
  );
}

const issueSchema = z.object({
  code: z.string(),
  url: z.string(),
  detail: z.string().optional(),
  severity: z.enum(["error", "warning", "notice"]).optional(),
});
type Issue = z.output<typeof issueSchema>;

export async function saveAudit(
  input: {
    projectId: string;
    domain: string;
    maxPages: number;
    lighthouse: boolean;
  },
  result: { issues: Issue[]; [key: string]: WarehouseValue },
) {
  "use step";
  const { workflowRunId } = getWorkflowMetadata();
  return withStepContext(async ({ sql }) => {
    if (!(await lockProject(sql, input.projectId)))
      return { ...result, diff: null };
    const [saved] = await sql<{ result: string }>`
      SELECT result::text AS result FROM reports
      WHERE project_id = ${input.projectId} AND run_id = ${workflowRunId}
    `;
    if (saved)
      return z.record(z.string(), z.json()).parse(JSON.parse(saved.result));
    const [previous] = await sql<{ issues: string | null }>`
      SELECT (result->'issues')::text AS issues FROM reports
      WHERE project_id = ${input.projectId} AND kind = 'site-audit' AND domain = ${input.domain}
      ORDER BY completed_at DESC, run_id DESC LIMIT 1
    `;
    const oldIssues = z
      .array(issueSchema)
      .parse(JSON.parse(previous?.issues ?? "[]"));
    const key = (issue: Issue) => JSON.stringify([issue.url, issue.code]);
    const oldKeys = new Set(oldIssues.map(key));
    const newKeys = new Set(result.issues.map(key));
    const diff = previous
      ? {
          newIssues: result.issues.filter((issue) => !oldKeys.has(key(issue))),
          fixed: oldIssues.filter((issue) => !newKeys.has(key(issue))),
        }
      : null;
    const report = { ...result, diff };
    await writeReport(sql, "site-audit", input, report);
    return report;
  });
}
