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
  "composes Outbound with the existing plugins, private routes and frozen migrations",
  { timeout: 300_000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), "graphed-outbound-"));
    try {
      const outdir = join(root, ".graphed-build");
      const scope = join(root, "node_modules/@graphed-plugins");
      await mkdir(scope, { recursive: true });
      for (const name of [
        "ad-spy",
        "ai-search",
        "dashboard",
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
      import outbound from "@graphed-plugins/outbound";
      import seoResearch from "@graphed-plugins/seo-research";
      import seoWriter from "@graphed-plugins/seo-writer";
      export default { plugins: [dashboard({}), googleAds({ writes: { enabled: false } }), adSpy({}), outbound({}), aiSearch({}), seoResearch({}), seoWriter({})] };
    `,
      );
      const { manifest } = await buildApp({ root, outdir });
      expect(manifest.plugins.map(({ name }) => name).sort()).toEqual([
        "ad-spy",
        "ai-search",
        "dashboard",
        "google-ads",
        "outbound",
        "seo-research",
        "seo-writer",
      ]);
      expect(
        manifest.plugins.find(({ name }) => name === "outbound")?.settings,
      ).toMatchObject({ defaultReplyMode: "draft", sync: false });
      const routes = manifest.routes.filter(
        ({ namespace }) => namespace === "outbound",
        "outbound",
      );
      expect(
        routes.every(
          ({ public: isPublic, path }) =>
            !isPublic && path.startsWith("/api/outbound/"),
        ),
      ).toBe(true);
      expect(
        routes.map(({ path }) => path.replace("/api/outbound/", "")).sort(),
      ).toEqual([
        "actions/approve-draft",
        "actions/daily-sync",
        "actions/discard-draft",
        "actions/save-playbook",
        "actions/save-settings",
        "actions/save-setup",
        "actions/set-reply-mode",
        "actions/start-draft",
        "actions/start-draft-batch",
        "actions/start-send",
        "actions/start-sync",
        "actions/test-playbook",
        "queries/campaign",
        "queries/campaigns",
        "queries/connection-test",
        "queries/draft-estimate",
        "queries/drafts",
        "queries/leads",
        "queries/playbook",
        "queries/sends",
        "queries/setup",
        "queries/sync-estimate",
        "queries/thread",
        "queries/unibox",
        "queries/usage",
      ]);
      expect(
        routes.find(({ path }) => path.endsWith("/start-send"))?.confirm,
      ).toBe(true);
      expect(
        manifest.tables
          .filter(({ schema }) => schema === "outbound")
          .map(({ name }) => name)
          .sort(),
      ).toEqual([
        "campaigns",
        "drafts",
        "leads",
        "messages",
        "playbooks",
        "sends",
        "setup",
        "tool_calls",
      ]);
      const migrations = manifest.migrations.filter(
        ({ namespace }) => namespace === "outbound",
        "outbound",
      );
      expect(migrations).toHaveLength(1);
      for (const { file, id, sha256 } of migrations) {
        const source = await readFile(
          join(pluginsRoot, "outbound", "migrations", id + ".sql"),
        );
        expect(sha256).toBe(createHash("sha256").update(source).digest("hex"));
        expect(await readFile(join(outdir, file))).toEqual(source);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
