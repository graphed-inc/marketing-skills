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
  "composes the AI search package with private routes and frozen migrations",
  { timeout: 300_000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), "graphed-ai-search-"));
    try {
      const outdir = join(root, ".graphed-build");
      await mkdir(join(root, "node_modules/@graphed-plugins"), {
        recursive: true,
      });
      await symlink(
        pluginRoot,
        join(root, "node_modules/@graphed-plugins/ai-search"),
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
      import aiSearch from "@graphed-plugins/ai-search";
      export default { plugins: [aiSearch({ domain: "https://www.example.com/" })] };
    `,
      );

      const result = await buildApp({ root, outdir });
      const { plugins, routes, migrations, tables } = result.manifest;
      expect(plugins).toEqual([
        expect.objectContaining({
          name: "ai-search",
          settings: {
            domain: "example.com",
            brand: "",
            competitors: [],
            location: 2840,
            language: "en",
          },
        }),
      ]);
      expect(
        routes.every(
          (route) => route.namespace === "ai-search" && !route.public,
        ),
      ).toBe(true);
      expect(
        routes.map(({ path }) => path.replace("/api/ai-search/", "")).sort(),
      ).toEqual([
        "actions/add-prompts",
        "actions/check",
        "actions/create-project",
        "actions/draft-brand",
        "actions/first-check",
        "actions/keyword-prompts",
        "actions/pause-prompt",
        "actions/remove-prompts",
        "actions/save-setup",
        "actions/update-project",
        "actions/weekly-check",
        "actions/write-prompts",
        "queries/answers",
        "queries/citations",
        "queries/competitors",
        "queries/estimate",
        "queries/facts",
        "queries/overview",
        "queries/plan",
        "queries/project",
        "queries/projects",
        "queries/prompts",
        "queries/recent-runs",
        "queries/run-status",
        "queries/setup",
        "queries/setup-run",
        "queries/setup-sources",
        "queries/traffic",
        "queries/usage",
      ]);
      expect(routes.filter(({ schedule }) => schedule)).toMatchObject([
        {
          path: "/api/ai-search/actions/weekly-check",
          schedule: { cron: "0 7 * * 1", tz: "UTC", input: {} },
          confirm: true,
        },
      ]);
      expect(tables.map(({ name }) => name).sort()).toEqual([
        "answers",
        "checks",
        "overview_changes",
        "overview_run_stats",
        "projects",
        "prompts",
        "setup",
        "tool_cache",
        "tool_calls",
      ]);
      const migrationIds = [
        "0000_initial",
        "0001_perpetual_thing",
        "0002_wakeful_roland_deschain",
        "0003_source_changes",
      ];
      expect(migrations.map(({ id }) => id)).toEqual(migrationIds);
      for (const id of migrationIds) {
        const source = await readFile(join(pluginRoot, `migrations/${id}.sql`));
        const sha256 = createHash("sha256").update(source).digest("hex");
        const file = `migrations/ai-search/${id}.sql`;
        expect(migrations).toContainEqual({
          namespace: "ai-search",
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
      expect(flow).toContain("runCheck");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
