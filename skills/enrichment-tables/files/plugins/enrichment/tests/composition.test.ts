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
  "composes Enrichment with the existing plugins, private routes and frozen migrations",
  { timeout: 300_000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), "graphed-enrichment-"));
    try {
      const outdir = join(root, ".graphed-build");
      const scope = join(root, "node_modules/@graphed-plugins");
      await mkdir(scope, { recursive: true });
      for (const name of [
        "ad-spy",
        "ai-search",
        "dashboard",
        "enrichment",
        "google-ads",
        "outbound",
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
      import googleAds from "@graphed-plugins/google-ads";
      import enrichment from "@graphed-plugins/enrichment";
      import outbound from "@graphed-plugins/outbound";
      import seoResearch from "@graphed-plugins/seo-research";
      import seoWriter from "@graphed-plugins/seo-writer";
      export default { plugins: [dashboard({}), googleAds({ writes: { enabled: false } }), adSpy({}), enrichment({}), outbound({}), aiSearch({}), seoResearch({}), seoWriter({})] };
    `,
      );
      const { manifest } = await buildApp({ root, outdir });
      expect(manifest.plugins.map(({ name }) => name).sort()).toEqual([
        "ad-spy",
        "ai-search",
        "dashboard",
        "enrichment",
        "google-ads",
        "outbound",
        "seo-research",
        "seo-writer",
      ]);
      expect(
        manifest.plugins.find(({ name }) => name === "enrichment")?.settings,
      ).toMatchObject({ confirmAbove: 0 });
      const routes = manifest.routes.filter(
        ({ namespace }) => namespace === "enrichment",
      );
      expect(
        routes.every(
          ({ public: isPublic, path }) =>
            !isPublic && path.startsWith("/api/enrichment/"),
        ),
      ).toBe(true);
      expect(
        routes.map(({ path }) => path.replace("/api/enrichment/", "")).sort(),
      ).toEqual([
        "actions/add-column",
        "actions/add-rows",
        "actions/create-sheet",
        "actions/delete-column",
        "actions/delete-rows",
        "actions/delete-sheet",
        "actions/import-csv",
        "actions/promote-field",
        "actions/rename-sheet",
        "actions/save-settings",
        "actions/save-setup",
        "actions/set-auto-update",
        "actions/start-lead-search",
        "actions/start-run",
        "actions/update-column",
        "actions/update-row",
        "queries/cell",
        "queries/export-csv",
        "queries/presets",
        "queries/run-estimate",
        "queries/setup",
        "queries/sheet",
        "queries/sheets",
        "queries/usage",
      ]);
      expect(
        routes.find(({ path }) => path.endsWith("/start-run"))?.confirm,
      ).toBe(true);
      expect(
        manifest.tables
          .filter(({ schema }) => schema === "enrichment")
          .map(({ name }) => name)
          .sort(),
      ).toEqual(["cells", "columns", "rows", "setup", "sheets", "tool_calls"]);
      const migrations = manifest.migrations.filter(
        ({ namespace }) => namespace === "enrichment",
      );
      expect(migrations).toHaveLength(1);
      for (const { file, id, sha256 } of migrations) {
        const source = await readFile(
          join(pluginsRoot, "enrichment", "migrations", id + ".sql"),
        );
        expect(sha256).toBe(createHash("sha256").update(source).digest("hex"));
        expect(await readFile(join(outdir, file))).toEqual(source);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
