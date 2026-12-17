import type { AppSql } from "@graphed/cloud-sdk";
import { z } from "zod";
import { record } from "./tool-results.js";

export const reportKind = z.enum([
  "site-overview",
  "keyword-research",
  "keyword-gap",
  "backlinks",
  "link-gap",
  "serp-check",
  "check-ranks",
  "site-audit",
  "local-grid",
  "refresh-list",
  "list-competitors",
]);
export const reportFilters = {
  kind: reportKind.optional(),
  runId: z.string().trim().min(1).max(200).optional(),
  limit: z.number().int().min(1).max(100).default(20),
};
export const filters = z.object(reportFilters);
type Filter = z.output<typeof filters> & {
  projectId: string;
  domain?: string;
  listId?: string;
};
type Row = {
  runId: string;
  kind: string;
  domain: string | null;
  input: string;
  result: string;
  completedAt: string;
};

export async function readReports(sql: AppSql, input: Filter) {
  const rows = await sql<Row>`
    SELECT run_id AS "runId", kind, domain, input::text, result::text, completed_at::text AS "completedAt"
    FROM "seo-research".reports
    WHERE project_id = ${input.projectId}
      AND (${input.kind ?? null}::text IS NULL OR kind = ${input.kind ?? null})
      AND (${input.domain ?? null}::text IS NULL OR domain = ${input.domain ?? null})
      AND (${input.runId ?? null}::text IS NULL OR run_id = ${input.runId ?? null})
      AND (${input.listId ?? null}::text IS NULL OR input->>'listId' = ${input.listId ?? null})
    ORDER BY completed_at DESC, run_id DESC LIMIT ${input.limit}::int
  `;
  return rows.map((row) => {
    const result = z.json().parse(JSON.parse(row.result));
    const failed = row.kind === "refresh-list" && record(result).status === "failed";
    return {
      ...row,
      input: z.json().parse(JSON.parse(row.input)),
      result,
      status: failed ? "failed" as const : "completed" as const,
    };
  });
}
