import { AsyncLocalStorage } from "node:async_hooks";
import type { AppSql, WarehouseRow, WarehouseValue } from "@graphed/cloud-sdk";
import { expect, it } from "vitest";
import { settings } from "../inputs.js";
import {
  dailyTrackingEstimate,
  listRefreshEstimate,
  scheduledLighthouseMaximum,
} from "../setup-shared.js";
import { localGrid } from "../workflows/local-grid.js";
import { checkRanks } from "../workflows/check-ranks.js";
import { refreshList } from "../workflows/list-research.js";
import { siteAudit } from "../workflows/site-audit.js";

type Call = { tool: string; input: WarehouseRow };

const projectRow = {
  id: "default",
  name: "Example",
  domain: "example.test",
  location: 2840,
  language: "en",
  competitors: "[]",
  brandTerms: "[]",
  about: "",
  gscSite: "auto",
  ga4Property: "auto",
  deleted: false,
};

async function runWithFixtures<Result>(
  sql: (statement: string, values: WarehouseValue[]) => WarehouseRow[],
  output: (call: Call) => WarehouseValue,
  run: () => Promise<Result>,
) {
  const storage = Reflect.get(
    globalThis,
    Symbol.for("WORKFLOW_STEP_CONTEXT_STORAGE"),
  );
  if (!(storage instanceof AsyncLocalStorage))
    throw new Error("Missing step context");
  const calls: Call[] = [];
  const updates: WarehouseValue[] = [];
  const context = {
    settings: settings.parse({ domain: "example.test", weeklyAudit: true }),
    sql: async (strings: TemplateStringsArray, ...values: WarehouseValue[]) =>
      sql(strings.join("?"), values),
    tools: {
      fetch: {
        async public(url: string) {
          const { hostname, pathname } = new URL(url);
          if (pathname.endsWith(".txt") || pathname.endsWith(".xml"))
            return { status: 404, body: "" };
          const links =
            hostname === "example.test" ? ["/a", "/b"] : ["/a", "/b", "/c"];
          return {
            status: 200,
            body:
              pathname === "/"
                ? links.map((path) => `<a href="${path}">Link</a>`).join("")
                : "",
            headers: { "content-type": "text/html" },
          };
        },
      },
      call: {
        async start(tool: string, input: WarehouseRow) {
          calls.push({ tool, input });
          return { run: String(calls.length - 1) };
        },
      },
      run(id: string) {
        return {
          async status() {
            const call = calls[Number(id)];
            if (!call) throw new Error(`Missing call ${id}`);
            return {
              status: "ready",
              run: id,
              output: output(call),
              billedMicros: 1,
            };
          },
        };
      },
    },
  };
  const globals = {
    "graphed.workflow.context": (
      callback: (value: typeof context) => ReturnType<AppSql>,
    ) => callback(context),
    "graphed.workflow.progress": async (update: WarehouseValue) => {
      updates.push(update);
    },
  };
  const previous = Object.entries(globals).map(([name, value]) => {
    const key = Symbol.for(name);
    const original = Reflect.get(globalThis, key);
    Reflect.set(globalThis, key, value);
    return { key, original };
  });
  try {
    const result = await storage.run(
      {
        workflowMetadata: { workflowRunId: "workflow" },
        stepMetadata: { stepId: "step" },
      },
      run,
    );
    return { calls, result, updates };
  } finally {
    for (const { key, original } of previous)
      Reflect.set(globalThis, key, original);
  }
}

it("selects the 200 highest-volume keywords before batching alphabetically", async () => {
  const keywords = Array.from({ length: 250 }, (_, index) => ({
    keyword: `term ${String(index).padStart(3, "0")}`,
    metrics: JSON.stringify(
      index < 48 ? {} : { volume: index <= 50 ? 0 : index },
    ),
    addedAt: "2026-01-01",
  }));
  const { calls, result, updates } = await runWithFixtures(
    (statement) => {
      if (statement.includes('FROM "seo-research".projects'))
        return [projectRow];
      if (statement.includes('FROM "seo-research".keyword_lists'))
        return [
          { id: "list", name: "Test", competitors: "[]", keywordCount: 250 },
        ];
      if (statement.includes('FROM "seo-research".list_keywords'))
        return keywords;
      if (statement.includes("FOR UPDATE")) return [{ id: "list" }];
      return [];
    },
    () => ({ tasks: [{ result: [{ items: [] }] }] }),
    () => refreshList({ projectId: "default", listId: "list" }),
  );
  expect(calls).toHaveLength(2);
  expect(calls.map(({ input }) => input.keywords)).toEqual([
    ["term 048", ...keywords.slice(51, 150).map(({ keyword }) => keyword)],
    keywords.slice(150).map(({ keyword }) => keyword),
  ]);
  expect(result).toMatchObject({ skipped: 50 });
  expect(updates.at(-1)).toMatchObject({
    checked: 200,
    total: 200,
    skipped: 50,
  });
  expect(listRefreshEstimate(250)).toMatchObject({
    credits: 5.382,
    maxCredits: 5.382,
  });
});

function projectRows(count: number) {
  return [
    projectRow,
    ...Array.from({ length: count - 1 }, (_, index) => ({
      ...projectRow,
      id: `project-${index + 2}`,
      domain: `project-${index + 2}.test`,
    })),
  ];
}

it("caps scheduled SERP requests across projects, including second pages", async () => {
  const { calls, result } = await runWithFixtures(
    (statement, [projectId]) => {
      if (statement.includes('FROM "seo-research".projects'))
        return projectRows(7);
      if (statement.includes("FROM tracked_keywords"))
        return Array.from({ length: 50 }, (_, index) => ({
          keyword: `${projectId} term ${index + 1}`,
        }));
      return [];
    },
    ({ input }) => ({
      organic:
        input.q === "default term 1"
          ? []
          : Array.from({ length: 5 }, (_, index) => ({
              link: `https://example.test/${index}`,
              position: index + 1,
            })),
    }),
    () => checkRanks({}),
  );
  expect(calls).toHaveLength(500);
  expect(dailyTrackingEstimate(350, true)).toMatchObject({
    credits: 40.25,
    maxCredits: 57.5,
  });
  expect(calls.filter(({ input }) => input.page === 2)).toHaveLength(249);
  expect(calls.at(-1)).toMatchObject({
    tool: "serper:search",
    input: { q: "project-6 term 1", page: 1 },
  });
  expect(result).toMatchObject({
    projects: [
      { projectId: "default" },
      { projectId: "project-2" },
      { projectId: "project-3" },
      { projectId: "project-4" },
      { projectId: "project-5" },
      {
        projectId: "project-6",
        ranks: [],
        skippedSecondPage: ["project-6 term 1"],
        skippedKeywords: Array.from(
          { length: 49 },
          (_, index) => `project-6 term ${index + 2}`,
        ),
      },
      {
        projectId: "project-7",
        ranks: [],
        skippedKeywords: Array.from(
          { length: 50 },
          (_, index) => `project-7 term ${index + 1}`,
        ),
      },
    ],
  });
});

it("caps scheduled Lighthouse calls across projects and still crawls skipped URLs", async () => {
  const { calls, result } = await runWithFixtures(
    (statement) => {
      if (statement.includes('FROM "seo-research".projects'))
        return projectRows(7);
      if (statement.includes("FOR UPDATE")) return [{ id: "project" }];
      return [];
    },
    () => ({
      tasks: [{ result: [{ categories: { performance: { score: 1 } } }] }],
    }),
    () => siteAudit({ maxPages: 30, lighthouse: true }),
  );
  expect(calls).toHaveLength(20);
  expect(scheduledLighthouseMaximum.maxCredits).toBe(11.5);
  expect(calls.at(-1)).toMatchObject({
    tool: "dataforseo:on_page.lighthouse.live.json",
    input: { url: "https://project-6.test/" },
  });
  expect(result).toMatchObject({
    projects: [
      { projectId: "default" },
      { projectId: "project-2" },
      { projectId: "project-3" },
      { projectId: "project-4" },
      { projectId: "project-5" },
      {
        projectId: "project-6",
        report: {
          crawled: 4,
          skippedLighthouseUrls: ["/a", "/b", "/c"].map(
            (path) => `https://project-6.test${path}`,
          ),
        },
      },
      {
        projectId: "project-7",
        report: {
          crawled: 4,
          speed: [],
          skippedLighthouseUrls: ["/", "/a", "/b", "/c"].map(
            (path) => `https://project-7.test${path}`,
          ),
        },
      },
    ],
  });
});

it("keeps ranked map locations when one paid grid point fails", async () => {
  let search = 0;
  const { result } = await runWithFixtures(
    (statement) =>
      statement.includes('FROM "seo-research".projects') ? [projectRow] : [],
    ({ input }) => {
      if (input.ll && ++search === 2)
        throw new Error("Provider result is no longer available");
      return { places: [{ title: "Example", latitude: 40, longitude: -120 }] };
    },
    () =>
      localGrid({
        projectId: "default",
        business: "Example",
        keyword: "maps",
        size: 3,
        spacingKm: 1,
      }),
  );
  expect(result).toMatchObject({ found: 8, total: 9 });
  expect(result.grid).toHaveLength(8);
});

const reconciles = (statement: string) =>
  statement.includes('FROM "seo-research".tool_calls') &&
  statement.includes("AND estimated");

it("reads final prices only after a project's rank check has saved its calls", async () => {
  const order: string[] = [];
  const { calls } = await runWithFixtures(
    (statement) => {
      if (reconciles(statement)) order.push("reconcile");
      if (statement.includes('FROM "seo-research".projects'))
        return [projectRow];
      if (statement.includes("FROM tracked_keywords"))
        return [{ keyword: "fixture" }];
      return [];
    },
    () => {
      order.push("paid call");
      return { organic: [{ link: "https://example.test/", position: 1 }] };
    },
    () => checkRanks({ projectId: "default" }),
  );
  expect(calls).toHaveLength(1);
  expect(order).toEqual(["paid call", "reconcile"]);
});

it("reads final prices only after a project's audit has saved its calls", async () => {
  const order: string[] = [];
  await runWithFixtures(
    (statement) => {
      if (reconciles(statement)) order.push("reconcile");
      if (statement.includes('FROM "seo-research".projects'))
        return [projectRow];
      if (statement.includes("FOR UPDATE")) return [{ id: "project" }];
      return [];
    },
    () => {
      order.push("paid call");
      return {
        tasks: [{ result: [{ categories: { performance: { score: 1 } } }] }],
      };
    },
    () => siteAudit({ projectId: "default", maxPages: 30, lighthouse: true }),
  );
  expect(order.at(-1)).toBe("reconcile");
  expect(order.filter((step) => step === "reconcile")).toHaveLength(1);
  expect(order).toContain("paid call");
});

function scheduledHistory(projects: ReturnType<typeof projectRows>) {
  const history: { projectId: WarehouseValue; kind: WarehouseValue; result: WarehouseRow; checkedAt: number }[] = [];
  let run = 0;
  const attempted = (report: WarehouseRow) => [
    ...Array.isArray(report.ranks) ? report.ranks.map((rank) => (rank as WarehouseRow).keyword) : [],
    ...Array.isArray(report.errors) ? report.errors.map((error) => (error as WarehouseRow).keyword) : [],
  ];
  return {
    next() { run++; },
    sql(statement: string, params: WarehouseValue[]): WarehouseRow[] {
      const [projectId] = params;
      if (statement.includes('FROM "seo-research".projects')) return projects;
      if (statement.includes("INSERT INTO reports")) {
        const [, kind, , , result, id] = params;
        if (typeof result !== "string") throw new Error("Missing report");
        history.push({ projectId: id, kind, result: JSON.parse(result), checkedAt: run });
      }
      if (statement.includes("GROUP BY project_id") && statement.includes("FROM reports")) {
        const [kind] = params;
        return projects.flatMap(({ id }) => {
          const latest = history.slice().reverse().find((entry) =>
            entry.projectId === id && entry.kind === kind &&
            (kind === "check-ranks" ? attempted(entry.result).length : Array.isArray(entry.result.speed) && entry.result.speed.length),
          );
          return latest ? [{ projectId: id, checkedAt: latest.checkedAt }] : [];
        });
      }
      if (statement.includes("FROM tracked_keywords")) {
        const keywords = Array.from({ length: projectId === "default" ? 501 : 2 }, (_, index) =>
          `${projectId} term ${String(index).padStart(3, "0")}`,
        );
        return keywords.map((keyword) => ({
          keyword,
          checkedAt: history.slice().reverse().find((entry) =>
            entry.projectId === projectId && attempted(entry.result).includes(keyword),
          )?.checkedAt ?? null,
        }));
      }
      if (statement.includes("FOR UPDATE")) return [{ id: "project" }];
      return [];
    },
  };
}

it("rotates rank checks across projects and across an oversized keyword list", async () => {
  const history = scheduledHistory(projectRows(3));
  const seen = new Set<WarehouseValue>();
  for (let run = 0; run < 4; run++) {
    history.next();
    const { calls } = await runWithFixtures(
      history.sql,
      ({ input }) => {
        if (typeof input.q === "string" && input.q.startsWith("default"))
          throw new Error("Search failed");
        return { organic: [] };
      },
      () => checkRanks({}),
    );
    expect(calls).toHaveLength(500);
    calls.forEach(({ input }) => seen.add(input.q));
  }
  expect(seen.has("default term 500")).toBe(true);
  expect(seen.has("project-2 term 000")).toBe(true);
  expect(seen.has("project-3 term 001")).toBe(true);
  expect(seen.size).toBe(505);
});

it("rotates Lighthouse checks after partially checked and failing projects", async () => {
  const projects = projectRows(7);
  const history = scheduledHistory(projects);
  const hosts = new Set<string>();
  for (let run = 0; run < 3; run++) {
    history.next();
    const { calls } = await runWithFixtures(
      history.sql,
      ({ input }) => {
        if (input.url === "https://example.test/") throw new Error("Lighthouse failed");
        return { tasks: [{ result: [{ categories: { performance: { score: 1 } } }] }] };
      },
      () => siteAudit({ maxPages: 30, lighthouse: true }),
    );
    expect(calls).toHaveLength(20);
    for (const { input } of calls) {
      if (typeof input.url === "string") hosts.add(new URL(input.url).hostname);
    }
  }
  expect([...hosts].sort()).toEqual(projects.map(({ domain }) => domain).sort());
});
