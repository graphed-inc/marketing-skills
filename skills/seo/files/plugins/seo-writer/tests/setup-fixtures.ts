import type { AppSql, SqlParam, SqlRow } from "@graphed/cloud-sdk";
import { settings } from "../inputs.js";
import { initialSetup } from "../setup.js";
import { briefResponse } from "./fixtures.js";

export function setupFixture({
  step = "brief",
  hasBrief = true,
  hasDraft = true,
  run = {
    runId: "failed-run",
    status: "failed",
    error: "Brief generation failed",
  },
}: {
  step?: "brief" | "draft";
  hasBrief?: boolean;
  hasDraft?: boolean;
  run?: {
    runId: string;
    status: string;
    error: string | null;
    workflowStatus?: string;
  } | null;
} = {}) {
  const config = settings.parse({ projectId: "coffee" });
  const itemId = "repotting-guide";
  const stored = {
    ...initialSetup(config),
    step,
    pending: "old-attempt",
    values: {
      ...initialSetup(config).values,
      itemId,
      briefId: step === "draft" ? "saved-brief" : "",
    },
  };
  const row = {
    state: JSON.stringify(stored),
    revision: 3,
    runId: run ? "failed-run" : null,
  };
  const sql: AppSql = async <Row extends SqlRow>(
    statement: TemplateStringsArray,
    ...params: SqlParam[]
  ) => {
    const query = statement.join("?");
    let result: SqlRow[] = [];
    if (query.includes('FROM "seo-writer".setup')) result = [row];
    if (query.includes('FROM "seo-writer".runs') && row.runId && run) {
      if (
        !params.includes(row.runId) ||
        !params.includes(config.projectId) ||
        !params.includes(step) ||
        !params.includes(itemId)
      )
        throw new Error(
          "Run lookup must use the claimed project, item, and step",
        );
      result = [run];
    }
    if (query.includes('"seo-research".projects'))
      result = [
        {
          id: config.projectId,
          domain: "coffee.example",
          location: 2840,
          language: "en",
          gscSite: null,
        },
      ];
    if (query.includes('INSERT INTO "seo-writer".setup'))
      Object.assign(row, {
        revision: Number(params[0]),
        state: String(params[1]),
        runId: null,
      });
    if (
      query.includes('FROM "seo-writer".briefs') &&
      hasBrief &&
      params[0] === itemId
    )
      result = [
        { id: "saved-brief", itemId, result: JSON.stringify(briefResponse) },
      ];
    if (
      query.includes('FROM "seo-writer".drafts') &&
      hasDraft &&
      params[0] === itemId
    )
      result = [
        {
          id: "saved-draft",
          itemId,
          briefId: "saved-brief",
          result: JSON.stringify({
            title: "Houseplant repotting guide",
            metaDescription: "Choose a pot.",
            excerpt: "Choose a pot.",
            markdown: "Check roots.",
            slug: "houseplant-repotting-guide",
            wordCount: 2,
            placedLinks: [],
          }),
        },
      ];
    return result as Row[];
  };
  return {
    config,
    sql,
    saveBrief() {
      hasBrief = true;
    },
  };
}
