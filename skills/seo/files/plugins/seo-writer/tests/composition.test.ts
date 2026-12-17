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

async function compose(includeResearch: boolean) {
  const root = await mkdtemp(join(tmpdir(), "graphed-seo-writer-"));
  const outdir = join(root, ".graphed-build");
  try {
    const modules = join(root, "node_modules");
    await mkdir(join(modules, "@graphed-plugins"), { recursive: true });
    for (const name of ["seo-research", "seo-writer"])
      await symlink(
        join(pluginsRoot, name),
        join(modules, "@graphed-plugins", name),
        "junction",
      );
    await symlink(
      fileURLToPath(new URL("../node_modules/workflow", import.meta.url)),
      join(modules, "workflow"),
      "junction",
    );
    await writeFile(join(root, "package.json"), '{"type":"module"}');
    await writeFile(
      join(root, "graphed.config.ts"),
      `
      import writer from "@graphed-plugins/seo-writer";
      ${includeResearch ? 'import research from "@graphed-plugins/seo-research";' : ""}
      export default { plugins: [writer({})${includeResearch ? ", research({})" : ""}] };
    `,
    );
    const { manifest } = await buildApp({ root, outdir });
    expect(manifest.plugins.map(({ name }) => name)).toEqual([
      "seo-research",
      "seo-writer",
    ]);
    expect(manifest.plugins[1]?.settings).toMatchObject({
      projectId: "default",
      cms: "none",
      dailyDrafts: 0,
      dailyCreditLimit: 100,
    });
    const routes = manifest.routes.filter(
      ({ namespace }) => namespace === "seo-writer",
    );
    expect(
      routes.every(
        ({ path, public: isPublic }) =>
          path.startsWith("/api/seo-writer/") && !isPublic,
      ),
    ).toBe(true);
    expect(
      routes.map(({ path }) => path.split("/api/seo-writer/")[1]).sort(),
    ).toEqual([
      "actions/add-queue",
      "actions/brief",
      "actions/daily-drafts",
      "actions/draft",
      "actions/draft-voice",
      "actions/push-to-cms",
      "actions/remove-queue",
      "actions/save-profile",
      "actions/save-setup",
      "actions/set-priority",
      "queries/brief",
      "queries/draft",
      "queries/estimate",
      "queries/keyword-sources",
      "queries/page-inventory",
      "queries/projects",
      "queries/queue",
      "queries/recent-runs",
      "queries/run-status",
      "queries/setup",
      "queries/usage",
    ]);
    expect(
      routes.filter(({ confirm }) => confirm).map(({ path }) => path),
    ).toEqual(
      expect.arrayContaining([
        "/api/seo-writer/actions/brief",
        "/api/seo-writer/actions/draft",
        "/api/seo-writer/actions/push-to-cms",
      ]),
    );
    expect(
      manifest.tables
        .filter(({ namespace }) => namespace === "seo-writer")
        .map(({ name }) => name)
        .sort(),
    ).toEqual([
      "briefs",
      "drafts",
      "pages",
      "profiles",
      "queue",
      "runs",
      "setup",
      "tool_cache",
      "tool_calls",
    ]);
    for (const name of [
      "projects",
      "keyword_lists",
      "list_keywords",
      "reports",
    ])
      expect(manifest.tables.filter((table) => table.name === name)).toEqual([
        { name, schema: "seo-research", namespace: "seo-research" },
      ]);
    expect(routes.filter(({ schedule }) => schedule)).toMatchObject([
      {
        path: "/api/seo-writer/actions/daily-drafts",
        schedule: { cron: "0 8 * * *", tz: "UTC", input: {} },
      },
    ]);
    expect(manifest.migrations.at(-1)?.namespace).toBe("seo-writer");
    const migrations = manifest.migrations.filter(
      ({ namespace }) => namespace === "seo-writer",
    );
    expect(migrations.map(({ id }) => id)).toEqual([
      "0000_initial",
      "0001_careful_next_avengers",
    ]);
    for (const { file, id, sha256 } of migrations) {
      const source = await readFile(
        join(pluginsRoot, "seo-writer", "migrations", id + ".sql"),
      );
      expect(sha256).toBe(createHash("sha256").update(source).digest("hex"));
      expect(await readFile(join(outdir, file))).toEqual(source);
      if (id === "0000_initial") {
        expect(source.toString()).toContain('CREATE SCHEMA "seo-writer"');
        expect(source.toString()).toContain(
          'REFERENCES "seo-research"."projects"',
        );
      }
      expect(source.toString()).not.toMatch(/CREATE TABLE "seo-research"/);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

it(
  "composes seo-writer after seo-research with private routes and frozen writer migrations",
  { timeout: 300_000 },
  () => compose(true),
);
it("requires seo-research to install seo-writer", async () => {
  await expect(compose(false)).rejects.toThrow(
    "Missing plugin dependency: seo-research",
  );
});
