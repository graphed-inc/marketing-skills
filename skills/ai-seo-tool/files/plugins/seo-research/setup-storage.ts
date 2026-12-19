import { projectSite } from "./search-site.js";
import type { AppSql } from "@graphed/cloud-sdk";
import { z } from "zod";
import { defaultProjectId, type SeoSettings } from "./inputs.js";
import {
  defaultProject,
  getProject,
  listProjects,
  lockProject,
  seedProject,
  updateProjectRecord,
} from "./projects.js";
import {
  aboutSetup,
  brandSetup,
  businessCompetitors,
  setupState,
  setupSteps,
  setupUpdate,
  siteSetup,
  sourcesSetup,
  splitTerms,
  type SeoSetup,
} from "./setup.js";

const storedSetup = setupState.extend({ result: z.json().optional() });

async function setupRow(sql: AppSql) {
  const [saved] = await sql<{ state: string; revision: number; runId: string | null }>`
    SELECT state::text, revision, run_id AS "runId" FROM "seo-research".setup WHERE id = 'install'
  `;
  if (!saved) return;
  const { step, values, pending } = storedSetup.parse(JSON.parse(saved.state));
  values.gscSite = projectSite(values.domain, values.gscSite) ?? "";
  const state = { step, values, pending };
  const [run] = saved.runId && state.pending
    ? await sql<{ status: string }>`
        SELECT status::text FROM workflow.workflow_runs WHERE id = ${saved.runId}
      `
    : [];
  const running = run?.status === "pending" || run?.status === "running";
  return {
    runId: saved.runId,
    running,
    previousAttempt: saved.runId ? state.pending : undefined,
    state: {
      ...state,
      pending: !saved.runId || running || run?.status === "completed"
        ? state.pending
        : undefined,
      revision: saved.revision,
    },
  };
}

export async function readSetup(sql: AppSql, settings: SeoSettings) {
  return (await setupRow(sql))?.state ?? initialSetup(sql, settings);
}

async function initialSetup(
  sql: AppSql,
  settings: SeoSettings,
): Promise<SeoSetup & { revision: number }> {
  const project =
    (await listProjects(sql, settings)).find(
      ({ id }) => id === defaultProjectId,
    ) ?? defaultProject(settings);
  return {
    step: "site" as const,
    revision: 0,
    values: {
      domain: project.domain === "example.com" ? "" : project.domain,
      location: project.location,
      language: project.language,
      about: project.about,
      competitors: project.competitors.join(", "),
      gscSite: project.gscSite ?? "",
      ga4Property: project.ga4Property ?? "",
      brandTerms: project.brandTerms.join(", "),
      warning: "",
    },
  };
}

export async function saveSetup(
  sql: AppSql,
  settings: SeoSettings,
  input: z.output<typeof setupUpdate>,
) {
  const saved = await setupRow(sql);
  const current = saved?.state ?? await initialSetup(sql, settings);
  const { revision, ...next } = input;
  if (current.revision !== revision)
    throw new Error("Setup changed in another tab. Reload to resume.");
  const from = current.step;
  if (from === null) throw new Error("Setup is complete");
  const expected = setupSteps[setupSteps.indexOf(from) + 1] ?? null;
  const skipsResearch =
    from === "research" && next.step === null && !current.pending;
  if (next.step !== expected && next.step !== from && !skipsResearch)
    throw new Error("Complete the current setup step first");
  if (saved?.running && next.step === from)
    throw new Error("Wait for the current setup run to finish");
  if (
    next.pending &&
    (next.step !== from ||
      !["draft", "research"].includes(from) ||
      current.pending || next.pending === saved?.previousAttempt)
  )
    throw new Error("The current step cannot start this Run");
  if (skipsResearch) next.values = { ...current.values };
  if (next.step !== from) {
    Object.assign(next.values, siteSetup.parse(next.values));
    if (["about", "sources", "brand", "research", "shortlist"].includes(from)) {
      aboutSetup.parse(next.values);
      if (
        !businessCompetitors(
          next.values.domain,
          splitTerms(next.values.competitors),
        ).length
      )
        throw new Error(
          "Add a real competitor with a domain distinct from yours",
        );
    }
    if (from === "sources" || from === "brand" || skipsResearch)
      sourcesSetup.parse(next.values);
    if (from === "brand") brandSetup.parse(next.values);
    if (from === "research" && next.step === "shortlist") {
      const reports = await sql`
        SELECT reports.run_id FROM setup JOIN reports USING (run_id)
        WHERE setup.id = 'install' AND reports.project_id = ${defaultProjectId}
          AND reports.kind = 'keyword-gap'
      `;
      if (!reports.length)
        throw new Error("Confirm and run the first research before continuing");
    }
  }
  next.values.gscSite = projectSite(next.values.domain, next.values.gscSite) ?? "";
  const rows = await sql`
    INSERT INTO setup (id, revision, state) VALUES ('install', ${revision + 1}::int, ${JSON.stringify(next)}::jsonb)
    ON CONFLICT (id) DO UPDATE SET state = excluded.state, revision = excluded.revision,
      run_id = CASE
        WHEN excluded.state->>'step' = 'shortlist' OR setup.state->>'step' = 'shortlist'
          OR setup.state->>'pending' = excluded.state->>'pending'
        THEN setup.run_id ELSE NULL END
    WHERE setup.revision = ${revision}::int
      AND setup.run_id IS NOT DISTINCT FROM ${saved?.runId ?? null}
    RETURNING revision
  `;
  if (!rows.length)
    throw new Error("Setup changed in another tab. Reload to resume.");
  if (from === "brand" && next.step === "research")
    await saveProject(sql, settings, next);
  return { ...next, revision: revision + 1 };
}

async function saveProject(
  sql: AppSql,
  settings: SeoSettings,
  { values }: SeoSetup,
) {
  const { domain, location, language, about, gscSite, ga4Property } = values;
  const competitors = businessCompetitors(
    domain,
    splitTerms(values.competitors),
  );
  const brandTerms = keywordsForSetup(values.brandTerms);
  await seedProject(sql, settings);
  await sql`UPDATE projects SET deleted_at = NULL WHERE id = ${defaultProjectId} AND deleted_at IS NOT NULL`;
  await lockProject(sql, defaultProjectId);
  const previous = await getProject(sql, settings, defaultProjectId);
  await updateProjectRecord(sql, previous, {
    name: previous.name === previous.domain ? domain : previous.name,
    domain,
    location,
    language,
    about,
    competitors,
    brandTerms,
    gscSite: gscSite.trim() || null,
    ga4Property: ga4Property.trim() || null,
  });
}

function keywordsForSetup(value: string) {
  return [...new Set(splitTerms(value).map((term) => term.toLowerCase()))];
}

/** Keeps a run's result for members who follow it without its Call. */
export async function saveSetupResult(
  sql: AppSql,
  runId: string,
  result: object,
) {
  await sql`
    UPDATE setup SET state = state || jsonb_build_object('result', ${JSON.stringify(result)}::jsonb)
    WHERE id = 'install' AND run_id = ${runId}
  `;
}

export async function claimSetupRun(
  sql: AppSql,
  step: "draft" | "research",
  attempt: string,
  runId: string,
  domain?: string,
) {
  const rows = await sql`
    UPDATE setup SET run_id = ${runId}
    WHERE id = 'install' AND state->>'step' = ${step} AND state->>'pending' = ${attempt}
      AND (run_id IS NULL OR run_id = ${runId})
      AND (${domain ?? null}::text IS NULL OR state->'values'->>'domain' = ${domain ?? null})
    RETURNING id
  `;
  if (!rows.length) throw new Error("Review and confirm this setup Run first");
}
