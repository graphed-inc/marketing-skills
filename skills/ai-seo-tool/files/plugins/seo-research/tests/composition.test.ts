import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { buildApp } from "@graphed/cloud-build";

const pluginRoot = fileURLToPath(new URL("../", import.meta.url));

it(
  "composes the SEO research package with private routes and frozen migrations",
  { timeout: 300_000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), "graphed-seo-research-"));
    try {
      const outdir = join(root, ".graphed-build");
      await mkdir(join(root, "node_modules/@graphed-plugins"), {
        recursive: true,
      });
      await symlink(
        pluginRoot,
        join(root, "node_modules/@graphed-plugins/seo-research"),
        "junction",
      );
      await symlink(
        fileURLToPath(new URL("../node_modules/workflow", import.meta.url)),
        join(root, "node_modules/workflow"),
        "junction",
      );
      await writeFile(
        join(root, "package.json"),
        JSON.stringify({ type: "module" }),
      );
      await writeFile(
        join(root, "graphed.config.ts"),
        `
      import seoResearch from "@graphed-plugins/seo-research";
      export default { plugins: [seoResearch({ domain: "https://www.example.com/", competitors: ["rival.example"] })] };
    `,
      );

      const result = await buildApp({ root, outdir });
      const { plugins, routes, migrations, tables } = result.manifest;
      expect(plugins).toEqual([
        expect.objectContaining({
          name: "seo-research",
          settings: {
            domain: "example.com",
            competitors: ["rival.example"],
            location: 2840,
            language: "en",
            weeklyAudit: false,
          },
        }),
      ]);
      expect(
        routes.every(
          (route) => route.namespace === "seo-research" && !route.public,
        ),
      ).toBe(true);
      expect(
        routes.map(({ path }) => path.replace("/api/seo-research/", "")).sort(),
      ).toEqual([
        "actions/add-list-keywords",
        "actions/add-tracked-keywords",
        "actions/attach-list-competitors",
        "actions/backlinks",
        "actions/check-ranks",
        "actions/create-list",
        "actions/create-project",
        "actions/delete-list",
        "actions/delete-project",
        "actions/draft-setup",
        "actions/first-research",
        "actions/import-tracked-keywords",
        "actions/keyword-gap",
        "actions/keyword-research",
        "actions/link-gap",
        "actions/list-competitors",
        "actions/local-grid",
        "actions/refresh-list",
        "actions/remove-list-keywords",
        "actions/remove-tracked-keywords",
        "actions/save-setup",
        "actions/serp-check",
        "actions/site-audit",
        "actions/site-overview",
        "actions/update-project",
        "queries/audit-history",
        "queries/backlink-estimate",
        "queries/ga4",
        "queries/gsc-competing-pages",
        "queries/gsc-declines",
        "queries/gsc-period-comparison",
        "queries/gsc-striking-distance",
        "queries/gsc-top-pages",
        "queries/gsc-top-queries",
        "queries/gsc-trend",
        "queries/keyword-gap-counts",
        "queries/keyword-list",
        "queries/keyword-lists",
        "queries/latest-audit",
        "queries/project",
        "queries/projects",
        "queries/rank-history",
        "queries/rank-summary",
        "queries/rankings",
        "queries/recent-runs",
        "queries/report",
        "queries/reports",
        "queries/run-status",
        "queries/setup",
        "queries/setup-run",
        "queries/setup-shortlist",
        "queries/setup-sources",
        "queries/usage",
      ]);
      expect(
        routes.find(
          ({ path }) => path === "/api/seo-research/actions/check-ranks",
        ),
      ).toMatchObject({
        schedule: { cron: "0 6 * * *", tz: "UTC", input: {} },
      });
      expect(tables.map(({ name }) => name).sort()).toEqual([
        "daily_positions",
        "keyword_count_backfills",
        "keyword_count_changes",
        "keyword_count_observations",
        "keyword_lists",
        "list_keywords",
        "projects",
        "reports",
        "setup",
        "tool_cache",
        "tool_calls",
        "tracked_keywords",
      ]);

      expect(
        routes.find(({ path }) => path.endsWith("/actions/site-audit")),
      ).toMatchObject({
        schedule: { cron: "0 7 * * 1", tz: "UTC" },
      });
      const migrationIds = [
        "0000_initial",
        "0001_project_workspace",
        "0002_setup",
        "0003_yielding_archangel",
        "0004_keyword_count_observations",
        "0005_source_changes",
      ];
      expect(migrations.map(({ id }) => id)).toEqual(migrationIds);
      for (const id of migrationIds) {
        const source = await readFile(join(pluginRoot, `migrations/${id}.sql`));
        const sha256 = createHash("sha256").update(source).digest("hex");
        const file = `migrations/seo-research/${id}.sql`;
        expect(migrations).toContainEqual({
          namespace: "seo-research",
          id,
          file,
          sha256,
        });
        expect(await readFile(join(outdir, file))).toEqual(source);
      }
      const flow = await readFile(
        join(outdir, ".well-known/workflow/v1/flow.mjs"),
        "utf8",
      );
      expect(flow).toContain("runKeywordGap");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

it("server-renders the workspace with a query loading fallback on direct loads", async () => {
  const [route, workspace] = await Promise.all([
    readFile(join(pluginRoot, "app/pages/seo/[[section]].vue"), "utf8"),
    readFile(join(pluginRoot, "app/components/SeoWorkspace.vue"), "utf8"),
  ]);
  expect(route).toMatch(/<SeoWorkspace\b[^>]*\/>/);
  expect(route).not.toContain("<ClientOnly>");
  expect(workspace).toMatch(
    /<Query :query="setup">\s*<template #loading>\s*<SkeletonCard label="Loading SEO workspace"/,
  );
});

it("mounts the overview alongside workspace reads and renders it independently of keyword counts", async () => {
  const component = (name: string) =>
    readFile(join(pluginRoot, `app/components/${name}.vue`), "utf8");
  const [workspace, overview] = await Promise.all([
    component("SeoWorkspace"),
    component("SeoOverview"),
  ]);
  expect(workspace).toMatch(/useQuery\(\s*"seo-research\/queries\/setup"/);
  expect(workspace).toMatch(/useQuery\(\s*"seo-research\/queries\/projects"/);
  expect(workspace).not.toMatch(/\bawait\b|<Suspense/);
  expect(workspace).toMatch(/<SeoOverview\b[^>]*:project-id="projectId"/);
  expect(workspace).toMatch(/<div v-show="workspaceReady"[\s\S]*?<SeoOverview/);
  expect(workspace).toMatch(
    /projectState\.value\.state !== "success" \|\| Boolean\(project\.value\)/,
  );
  expect(overview).toMatch(/useQuery\(\s*"seo-research\/queries\/report"/);
  expect(overview).toMatch(
    /useQuery\(\s*"seo-research\/queries\/keyword-gap-counts"/,
  );
  expect(overview).not.toMatch(/\bawait\b/);
  expect(overview).toMatch(/<Query :query="report">[\s\S]*?<KpiTile/);
  expect(overview).toMatch(/<Query :query="keywordCounts"/);
});
