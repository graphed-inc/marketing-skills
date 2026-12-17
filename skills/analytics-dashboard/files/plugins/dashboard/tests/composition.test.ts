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
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import { buildApp } from "@graphed/cloud-build";

const pluginsRoot = fileURLToPath(new URL("../../", import.meta.url));

it(
  "composes dashboard with ad-spy and three SEO plugins, private routes and frozen migrations",
  { timeout: 300_000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), "graphed-dashboard-"));
    try {
      const outdir = join(root, ".graphed-build");
      const scope = join(root, "node_modules/@graphed-plugins");
      await mkdir(scope, { recursive: true });
      for (const name of [
        "ad-spy",
        "ai-search",
        "dashboard",
        "seo-research",
        "seo-writer",
      ])
        await symlink(join(pluginsRoot, name), join(scope, name), "junction");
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
      import dashboard from "@graphed-plugins/dashboard";
      import adSpy from "@graphed-plugins/ad-spy";
      import aiSearch from "@graphed-plugins/ai-search";
      import seoResearch from "@graphed-plugins/seo-research";
      import seoWriter from "@graphed-plugins/seo-writer";
      export default { plugins: [dashboard({}), adSpy({}), aiSearch({}), seoResearch({}), seoWriter({})] };
    `,
      );
      const { manifest, functionsPath } = await buildApp({ root, outdir });
      expect(manifest.plugins.map(({ name }) => name).sort()).toEqual([
        "ad-spy",
        "ai-search",
        "dashboard",
        "seo-research",
        "seo-writer",
      ]);
      expect(
        manifest.plugins.find(({ name }) => name === "dashboard")?.settings,
      ).toEqual({ defaultRange: 90, suggestions: true });
      const routes = manifest.routes.filter(
        ({ namespace }) => namespace === "dashboard",
      );
      expect(
        routes.every(
          ({ public: isPublic, path }) =>
            !isPublic && path.startsWith("/api/dashboard/"),
        ),
      ).toBe(true);
      expect(
        routes.map(({ path }) => path.replace("/api/dashboard/", "")).sort(),
      ).toEqual([
        "actions/delete-board",
        "actions/on-warehouse-sync",
        "actions/refresh-board",
        "actions/refresh-sources",
        "actions/reorder-boards",
        "actions/save-board",
        "actions/save-setup",
        "actions/suggest-boards",
        "queries/board",
        "queries/boards",
        "queries/columns",
        "queries/setup",
        "queries/sources",
        "queries/suggestion-estimate",
        "queries/usage",
      ]);
      expect(
        routes.find(({ path }) => path.endsWith("/suggest-boards"))?.confirm,
      ).toBe(true);
      expect(
        manifest.tables
          .filter(({ schema }) => schema === "dashboard")
          .map(({ name }) => name)
          .sort(),
      ).toEqual([
        "board_snapshots",
        "boards",
        "refresh_claims",
        "setup",
        "source_catalog",
        "source_columns",
        "tool_calls",
        "warehouse_sync_events",
      ]);
      const artifact: {
        functions: Record<string, { handler: { workflowId?: string } }>;
      } = await import(pathToFileURL(functionsPath).href);
      for (const route of ["on-warehouse-sync", "refresh-board", "refresh-sources"]) {
        const action = artifact.functions[`/api/dashboard/actions/${route}`];
        expect(action).toBeDefined();
        expect(action?.handler.workflowId).toBeUndefined();
      }
      expect(
        artifact.functions["/api/dashboard/actions/save-board"]?.handler
          .workflowId,
      ).toMatch(/\/\/saveBoard$/);
      const flow = await readFile(
        join(outdir, ".well-known/workflow/v1/flow.mjs"),
        "utf8",
      );
      for (const entry of [
        "refreshBoard",
        "refreshSources",
        "claimBoardRefresh",
        "claimSourceRefresh",
        "clearRefresh",
        "materializeBoard",
        "materializeSources",
        "refreshStatus",
        "enqueueBoardRefresh",
      ]) {
        expect(flow).toContain(`//${entry}`);
      }
      const migrations = manifest.migrations.filter(
        ({ namespace }) => namespace === "dashboard",
      );
      expect(migrations.map(({ id }) => id)).toEqual([
        "0000_initial",
        "0001_reserve_suggestion_usage",
        "0002_dashboard_projections",
        "0003_refresh_claims",
        "0004_warehouse_sync_events",
      ]);
      for (const { file, id, sha256 } of migrations) {
        const source = await readFile(
          join(pluginsRoot, "dashboard", "migrations", id + ".sql"),
        );
        expect(sha256).toBe(createHash("sha256").update(source).digest("hex"));
        expect(await readFile(join(outdir, file))).toEqual(source);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
