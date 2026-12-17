import { withStepContext, type StepContext } from "@graphed/cloud-sdk";
import type { z } from "zod";
import {
  projectRow,
  type AiSearchSettings,
  type createProjectInput,
  type updateProjectInput,
  type addPromptsInput,
  type pausePromptInput,
  type removePromptsInput,
} from "../inputs.js";
import {
  getProject,
  insertProject,
  insertPrompts,
  seedProject,
  updateProject,
} from "../projects.js";

export async function createProjectRecord(
  input: z.output<typeof createProjectInput>,
) {
  "use step";
  return withStepContext(
    async ({ sql, settings }: StepContext<AiSearchSettings>) => {
      const { projectId, ...config } = input;
      await insertProject(
        sql,
        projectRow.parse({
          ...config,
          id: projectId,
          location: config.location ?? settings.location,
          language: config.language ?? settings.language,
        }),
      );
      return getProject(sql, settings, projectId);
    },
  );
}

export async function updateProjectRecord(
  input: z.output<typeof updateProjectInput>,
) {
  "use step";
  return withStepContext(({ sql, settings }: StepContext<AiSearchSettings>) => {
    const { projectId, ...changes } = input;
    return updateProject(sql, settings, projectId, changes);
  });
}

export async function addPromptRecords(
  input: z.output<typeof addPromptsInput>,
) {
  "use step";
  return withStepContext(
    async ({ sql, settings }: StepContext<AiSearchSettings>) => {
      await seedProject(sql, settings, input.projectId);
      await getProject(sql, settings, input.projectId);
      return {
        added: await insertPrompts(sql, input.projectId, input.prompts),
      };
    },
  );
}

export async function pausePromptRecord(
  input: z.output<typeof pausePromptInput>,
) {
  "use step";
  return withStepContext(async ({ sql }) => {
    const [row] = await sql<{ active: boolean }>`
      UPDATE "ai-search".prompts SET active = ${input.active}::boolean
      WHERE project_id = ${input.projectId} AND id = ${input.promptId} AND removed_at IS NULL
      RETURNING active
    `;
    if (!row) throw new Error("Prompt not found");
    return row;
  });
}

export async function removePromptRecords(
  input: z.output<typeof removePromptsInput>,
) {
  "use step";
  return withStepContext(async ({ sql }) => {
    const rows = await sql`
      UPDATE "ai-search".prompts SET active = false, removed_at = now()
      WHERE project_id = ${input.projectId} AND removed_at IS NULL
        AND id IN (SELECT jsonb_array_elements_text(${JSON.stringify(input.promptIds)}::jsonb)) RETURNING id
    `;
    return { removed: rows.length };
  });
}
