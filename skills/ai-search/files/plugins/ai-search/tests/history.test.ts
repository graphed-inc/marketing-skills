import type { AppSql, SqlParam, SqlRow } from "@graphed/cloud-sdk";
import { expect, it } from "vitest";
import { readSamples, recentChecks, promptAnswers } from "../history.js";
import { projectRow, settings, type Project } from "../inputs.js";
import { readOverview } from "../overview-storage.js";
import { getProject, updateProject } from "../projects.js";
import facts from "../queries/facts.js";
import prompts from "../queries/prompts.js";

const configured = settings.parse({ domain: "north.example" });
const project = projectRow.parse({
  id: "north",
  domain: "north.example",
  brand: "North Star",
  aliases: ["NSA"],
  location: 2840,
  language: "en",
  competitors: [{ name: "Rival", domain: "rival.example" }],
});

/** Saves one project edit and reports whether older checks stop counting. */
async function startsNewHistory(changes: Partial<Omit<Project, "id">>) {
  let reset: SqlParam | undefined;
  const sql: AppSql = async <Row extends SqlRow>(
    strings: TemplateStringsArray,
    ...values: SqlParam[]
  ) => {
    const statement = strings.join("?");
    if (statement.includes("UPDATE")) {
      if (statement.includes("SET config")) reset = values[1];
    }
    const rows: SqlRow[] = statement.includes("FOR UPDATE")
      ? [{ id: project.id, config: JSON.stringify(project) }]
      : [];
    return rows as Row[];
  };
  await updateProject(sql, configured, project.id, changes);
  return reset;
}

it("starts a new history only when the project tracks a different business", async () => {
  expect(
    await startsNewHistory({ brand: "Acme", domain: "acme.example" }),
  ).toBe(true);
  expect(
    await startsNewHistory({
      brand: "Acme",
      domain: "acme.example",
      aliases: [],
    }),
  ).toBe(true);
  for (const changes of [
    { brand: "North Star Analytics" },
    { domain: "northstar.example" },
    { brand: "Acme", domain: "acme.example", aliases: ["North-Star"] },
    { brand: "NSA", domain: "nsa.example", aliases: [] },
    { about: "Analytics for small teams" },
  ])
    expect(await startsNewHistory(changes), JSON.stringify(changes)).toBe(
      false,
    );
});

it("reads a project whose saved config has a history start", async () => {
  const sql: AppSql = async <Row extends SqlRow>() => {
    const rows: SqlRow[] = [
      {
        id: project.id,
        config: JSON.stringify({
          ...project,
          historyFrom: "2026-12-01T00:00:00Z",
        }),
      },
    ];
    return rows as Row[];
  };
  expect(await getProject(sql, configured, project.id)).toEqual(project);
});

it("leaves older checks out of every view of a project's history", async () => {
  const statements: string[] = [];
  const sql: AppSql = async <Row extends SqlRow>(
    strings: TemplateStringsArray,
  ) => {
    const statement = strings.join("?");
    statements.push(statement);
    let rows: SqlRow[] = [];
    if (statement.includes("SELECT id, config::text"))
      rows = [{ id: project.id, config: JSON.stringify(project) }];
    if (statement.includes("SELECT id, text, topic"))
      rows = [{ id: "p", text: "Best analytics tool", active: true }];
    return rows as Row[];
  };
  const page = { limit: 10, offset: 0 };
  const history = { projectId: project.id, days: 30 };
  const ctx = { sql, settings: configured };
  await readSamples(sql, history);
  await promptAnswers(sql, { ...history, ...page, promptId: "p" });
  await recentChecks(sql, { projectId: project.id, ...page });
  await readOverview(sql, history);
  await facts.handler({ ...history, ...page }, ctx);
  await prompts.handler({ projectId: project.id, ...page }, ctx);
  const reads = statements.filter((statement) =>
    /"ai-search"\.(answers|checks|overview_run_stats)\b/.test(statement),
  );
  expect(reads.length).toBeGreaterThanOrEqual(6);
  for (const read of reads) expect(read).toContain("'historyFrom'");
});
