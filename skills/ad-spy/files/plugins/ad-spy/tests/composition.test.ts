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

const pluginsRoot = fileURLToPath(new URL("../../", import.meta.url));

it(
  "composes ad-spy with three SEO plugins, private routes and frozen migrations",
  { timeout: 300_000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), "graphed-ad-spy-"));
    try {
      const outdir = join(root, ".graphed-build");
      const scope = join(root, "node_modules/@graphed-plugins");
      await mkdir(scope, { recursive: true });
      for (const name of ["ad-spy", "ai-search", "seo-research", "seo-writer"])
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
      import adSpy from "@graphed-plugins/ad-spy";
      import aiSearch from "@graphed-plugins/ai-search";
      import seoResearch from "@graphed-plugins/seo-research";
      import seoWriter from "@graphed-plugins/seo-writer";
      export default { plugins: [adSpy({}), aiSearch({}), seoResearch({}), seoWriter({})] };
    `,
      );
      const { manifest } = await buildApp({ root, outdir });
      expect(manifest.plugins.map(({ name }) => name).sort()).toEqual([
        "ad-spy",
        "ai-search",
        "seo-research",
        "seo-writer",
      ]);
      expect(
        manifest.plugins.find(({ name }) => name === "ad-spy")?.settings,
      ).toEqual({
        brand: { domain: "", name: "" },
        competitors: [],
        platforms: ["meta", "google", "linkedin"],
        adsPerPull: 20,
        maxMetaPages: 15,
        transcripts: false,
        dailyPull: false,
        dailyCreditLimit: 100,
      });
      const routes = manifest.routes.filter(
        ({ namespace }) => namespace === "ad-spy",
      );
      expect(
        routes.every(
          ({ public: isPublic, path }) =>
            !isPublic && path.startsWith("/api/ad-spy/"),
        ),
      ).toBe(true);
      expect(
        routes.map(({ path }) => path.replace("/api/ad-spy/", "")).sort(),
      ).toEqual([
        "actions/concepts",
        "actions/daily-pull",
        "actions/draft-brand",
        "actions/pull",
        "actions/research",
        "actions/resolve-competitors",
        "actions/retag",
        "actions/save-settings",
        "actions/save-setup",
        "queries/ad",
        "queries/ads",
        "queries/cell",
        "queries/competitors",
        "queries/estimate",
        "queries/gap-matrix",
        "queries/mapping-diagnostics",
        "queries/recent-runs",
        "queries/run-status",
        "queries/setup",
        "queries/setup-summary",
        "queries/usage",
      ]);
      expect(
        routes
          .filter(({ confirm }) => confirm)
          .map(({ path }) => path.split("/").at(-1))
          .sort(),
      ).toEqual([
        "concepts",
        "daily-pull",
        "draft-brand",
        "pull",
        "research",
        "resolve-competitors",
        "retag",
      ]);
      expect(
        manifest.tables
          .filter(({ schema }) => schema === "ad-spy")
          .map(({ name }) => name)
          .sort(),
      ).toEqual([
        "ads",
        "competitor_changes",
        "competitor_summaries",
        "concepts",
        "mapping_diagnostics",
        "research",
        "research_cell_projections",
        "research_changes",
        "research_projections",
        "runs",
        "setup",
        "tool_cache",
        "tool_calls",
      ]);
      expect(routes.filter(({ schedule }) => schedule)).toMatchObject([
        {
          path: "/api/ad-spy/actions/daily-pull",
          schedule: { cron: "0 8 * * *", tz: "UTC", input: {} },
          confirm: true,
        },
      ]);
      const migrations = manifest.migrations.filter(
        ({ namespace }) => namespace === "ad-spy",
      );
      expect(migrations.map(({ id }) => id)).toEqual([
        "0000_initial",
        "0001_unknown_jigsaw",
        "0002_talented_bucky",
        "0003_reconciled_tool_calls",
        "0004_spooky_stephen_strange",
        "0005_long_the_hood",
        "0006_source_changes",
      ]);
      for (const { file, id, sha256 } of migrations) {
        const source = await readFile(
          join(pluginsRoot, "ad-spy", "migrations", id + ".sql"),
        );
        expect(sha256).toBe(createHash("sha256").update(source).digest("hex"));
        expect(await readFile(join(outdir, file))).toEqual(source);
      }
      const sql = await readFile(
        join(pluginsRoot, "ad-spy/migrations/0000_initial.sql"),
      );
      expect(sql.toString()).toContain('CREATE TYPE "ad-spy"."hook_type"');
      expect(sql.toString()).toContain('CREATE TYPE "ad-spy"."creative_style"');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
