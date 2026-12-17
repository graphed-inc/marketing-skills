import {
  withStepContext,
  type StepContext,
  type WarehouseRow,
} from "@graphed/cloud-sdk";
import type { z } from "zod";
import { getProject, lockProject, seedProject } from "../projects.js";
import type { SeoSettings } from "../inputs.js";
import {
  lockList,
  readList,
  type createListInput,
  type listCompetitorsInput,
  type listInput,
  type listKeywordsInput,
  type removeListKeywordsInput,
} from "../lists.js";
import { writeReport } from "./storage.js";

export async function createList(input: z.output<typeof createListInput>) {
  "use step";
  return withStepContext(
    async ({ sql, settings }: StepContext<SeoSettings>) => {
      await seedProject(sql, settings);
      if (!(await lockProject(sql, input.projectId)))
        throw new Error("Project not found");
      await sql`
      INSERT INTO keyword_lists (project_id, id, name, competitors)
      VALUES (${input.projectId}, ${input.listId}, ${input.name}, '[]'::jsonb)
      ON CONFLICT (project_id, id) DO NOTHING
    `;
      return readList(sql, input);
    },
  );
}

export async function deleteList(input: z.output<typeof listInput>) {
  "use step";
  return withStepContext(async ({ sql }) => {
    await sql`
      UPDATE keyword_lists SET deleted_at = now() WHERE project_id = ${input.projectId}
        AND id = ${input.listId} AND deleted_at IS NULL
    `;
    await sql`DELETE FROM list_keywords WHERE project_id = ${input.projectId} AND list_id = ${input.listId}`;
    return { listId: input.listId };
  });
}

export async function addListKeywords(
  input: z.output<typeof listKeywordsInput>,
) {
  "use step";
  return withStepContext(async ({ sql }) => {
    if (!(await lockList(sql, input)))
      throw new Error("Keyword list not found");
    const keywords = new Map<string, WarehouseRow>();
    for (const item of input.keywords) {
      const { keyword, ...metrics } =
        typeof item === "string" ? { keyword: item } : item;
      keywords.set(keyword, { ...keywords.get(keyword), ...metrics });
    }
    const values = [...keywords].map(([keyword, metrics]) => ({
      keyword,
      metrics,
    }));
    const rows = await sql`
      INSERT INTO list_keywords (project_id, list_id, keyword, metrics)
      SELECT ${input.projectId}, ${input.listId}, keyword, metrics
      FROM jsonb_to_recordset(${JSON.stringify(values)}::jsonb) AS terms(keyword text, metrics jsonb)
      ORDER BY keyword
      ON CONFLICT (project_id, list_id, keyword) DO UPDATE
        SET metrics = list_keywords.metrics || excluded.metrics
      RETURNING keyword
    `;
    return { added: rows.length };
  });
}

export async function removeListKeywords(
  input: z.output<typeof removeListKeywordsInput>,
) {
  "use step";
  return withStepContext(async ({ sql }) => {
    const rows = await sql`
      DELETE FROM list_keywords WHERE project_id = ${input.projectId} AND list_id = ${input.listId}
        AND keyword IN (SELECT jsonb_array_elements_text(${JSON.stringify(input.keywords)}::jsonb))
      RETURNING keyword
    `;
    return { removed: rows.length };
  });
}

export async function attachListCompetitors(
  input: z.output<typeof listCompetitorsInput>,
) {
  "use step";
  return withStepContext(async ({ sql }) => {
    if (!(await lockList(sql, input)))
      throw new Error("Keyword list not found");
    await sql`
      UPDATE keyword_lists SET competitors = ${JSON.stringify([...new Set(input.competitors)])}::jsonb
      WHERE project_id = ${input.projectId} AND id = ${input.listId}
    `;
    return readList(sql, input);
  });
}

export async function listWorkInput(input: z.output<typeof listInput>) {
  "use step";
  return withStepContext(
    async ({ sql, settings }: StepContext<SeoSettings>) => {
      const project = await getProject(sql, settings, input.projectId);
      const list = await readList(sql, input);
      if (!list) throw new Error("Keyword list not found");
      return { ...project, ...input, keywords: list.keywords };
    },
  );
}

export async function saveListMetrics(
  input: z.output<typeof listInput> & { domain: string },
  metrics: (WarehouseRow & { keyword: string })[],
  skipped = 0,
  batchOnly = false,
) {
  "use step";
  return withStepContext(async ({ sql }) => {
    if (!(await lockList(sql, input)))
      throw new Error("Keyword list not found");
    const rows = await sql`
      UPDATE list_keywords AS k SET metrics = k.metrics || (terms.metrics - 'keyword')
      FROM jsonb_array_elements(${JSON.stringify(metrics)}::jsonb) AS terms(metrics)
      WHERE k.project_id = ${input.projectId} AND k.list_id = ${input.listId}
        AND k.keyword = terms.metrics->>'keyword'
      RETURNING k.keyword
    `;
    const result = { refreshed: rows.length, skipped };
    if (!batchOnly) await writeReport(sql, "refresh-list", input, result);
    return result;
  });
}
