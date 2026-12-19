import { projectSite } from "./search-site.js";
import type { AppSql } from "@graphed/cloud-sdk";
import {
  defaultProjectId,
  distinctFromBrand,
  projectRow,
  type AiSearchSettings,
  type Project,
  type Prompt,
  type PromptInput,
} from "./inputs.js";

export function defaultProject(settings: AiSearchSettings) {
  return projectRow.parse({
    ...settings,
    brand: settings.brand || settings.domain,
    id: defaultProjectId,
  });
}

type Row = { id: string; config: string };
// `historyFrom` is stored with the project but is not a project setting. Checks
// that started before it belong to another business, so history reads skip them.
function decode(row: Row) {
  const config = { ...JSON.parse(row.config), id: row.id };
  delete config.historyFrom;
  const project = projectRow.parse(config);
  project.gscSite = projectSite(project.domain, project.gscSite);
  return project;
}

export async function getProject(
  sql: AppSql,
  settings: AiSearchSettings,
  id: string,
) {
  const [row] =
    await sql<Row>`SELECT id, config::text FROM "ai-search".projects WHERE id = ${id}`;
  if (row) return decode(row);
  if (id === defaultProjectId) return defaultProject(settings);
  throw new Error("Project not found");
}

export async function listProjects(sql: AppSql, settings: AiSearchSettings) {
  const rows =
    await sql<Row>`SELECT id, config::text FROM "ai-search".projects ORDER BY id`;
  const result = rows.map(decode);
  if (!result.some(({ id }) => id === defaultProjectId))
    result.unshift(defaultProject(settings));
  return result;
}

export async function insertProject(sql: AppSql, { id, ...config }: Project) {
  config.gscSite = projectSite(config.domain, config.gscSite);
  await sql`INSERT INTO "ai-search".projects (id, config, overview_ready) VALUES (${id}, ${JSON.stringify(config)}::jsonb, true) ON CONFLICT DO NOTHING`;
}

export async function seedProject(
  sql: AppSql,
  settings: AiSearchSettings,
  id: string,
) {
  if (id === defaultProjectId)
    await insertProject(sql, defaultProject(settings));
}

export async function lockProject(sql: AppSql, id: string) {
  const [row] =
    await sql<Row>`SELECT id, config::text FROM "ai-search".projects WHERE id = ${id} FOR UPDATE`;
  if (!row) throw new Error("Project not found");
  return decode(row);
}

type Identity = Pick<Project, "brand" | "aliases" | "domain">;
const nameKey = (name: string) =>
  name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const knownAs = ({ brand, aliases, domain }: Identity) =>
  [brand, domain, ...aliases].map(nameKey);

/** A rename or a new domain keeps history. Changing both tracks another business. */
function sameBusiness(before: Identity, after: Identity) {
  return (
    knownAs(after).includes(nameKey(before.brand)) ||
    knownAs(after).includes(nameKey(before.domain)) ||
    knownAs(before).includes(nameKey(after.brand))
  );
}

export async function updateProject(
  sql: AppSql,
  settings: AiSearchSettings,
  id: string,
  changes: Partial<Omit<Project, "id">>,
) {
  await seedProject(sql, settings, id);
  const { id: projectId, ...previous } = await lockProject(sql, id);
  const config = projectRow.omit({ id: true }).parse({
    ...previous,
    ...Object.fromEntries(
      Object.entries(changes).filter(([, value]) => value !== undefined),
    ),
  });
  config.gscSite = projectSite(config.domain, config.gscSite);
  if (!distinctFromBrand(config))
    throw new Error("Competitors must be distinct from the brand");
  await sql`UPDATE "ai-search".projects SET config = ${JSON.stringify(config)}::jsonb ||
    CASE WHEN ${!sameBusiness(previous, config)}::boolean
      THEN jsonb_build_object('historyFrom', now())
      ELSE jsonb_strip_nulls(jsonb_build_object('historyFrom', config->'historyFrom'))
    END
    WHERE id = ${id}`;
  return { id: projectId, ...config };
}

export function promptKey(text: string) {
  return text.trim().replace(/\s+/g, " ").toLowerCase();
}

export async function insertPrompts(
  sql: AppSql,
  projectId: string,
  items: PromptInput[],
) {
  if (!items.length) return 0;
  const { randomUUID } = await import("node:crypto");
  const unique = new Map(items.map((item) => [promptKey(item.text), item]));
  const payload = [...unique].map(([text_key, item]) => ({
    ...item,
    id: randomUUID(),
    text_key,
  }));
  const inserted = await sql`
    INSERT INTO "ai-search".prompts AS prompts (project_id, id, text, text_key, topic, funnel, source, volume, active)
    SELECT ${projectId}, id, text, text_key, topic, funnel, source, volume, active
    FROM jsonb_to_recordset(${JSON.stringify(payload)}::jsonb)
      AS item(id text, text text, text_key text, topic text, funnel text, source text, volume int, active boolean)
    ORDER BY text_key
    ON CONFLICT (project_id, text_key) DO UPDATE SET
      removed_at = NULL, active = excluded.active, topic = excluded.topic,
      funnel = excluded.funnel, source = excluded.source, volume = excluded.volume
    WHERE prompts.removed_at IS NOT NULL RETURNING id
  `;
  return inserted.length;
}

export async function activePrompts(sql: AppSql, projectId: string) {
  return sql<Prompt>`
    SELECT id, text, topic, funnel, source, volume, active
    FROM "ai-search".prompts AS prompts
    WHERE project_id = ${projectId} AND removed_at IS NULL AND active
    ORDER BY (SELECT max(captured_at) FROM "ai-search".answers
      WHERE project_id = prompts.project_id AND prompt_id = prompts.id) ASC NULLS FIRST, text_key, id
  `;
}

export function promptFunnels(sql: AppSql, projectId: string, ids: string[]) {
  return sql<Pick<Prompt, "id" | "funnel">>`
    SELECT id, funnel FROM "ai-search".prompts
    WHERE project_id = ${projectId} AND id IN (SELECT jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))
  `;
}
