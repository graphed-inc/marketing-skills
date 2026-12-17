import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

// Each plugin owns a Postgres schema named after it, and nothing else
// creates it, so the plugin's first migration must.
const pluginsRoot = fileURLToPath(new URL("../../", import.meta.url));
const plugins = readdirSync(pluginsRoot, { withFileTypes: true })
  .filter(
    (entry) =>
      entry.isDirectory() &&
      existsSync(join(pluginsRoot, entry.name, "plugin.ts")),
  )
  .map((entry) => entry.name)
  .sort();

test.each(plugins)("%s's first migration creates its schema", (plugin) => {
  const directory = join(pluginsRoot, plugin, "migrations");
  const [first] = readdirSync(directory)
    .filter((file) => file.endsWith(".sql"))
    .sort();
  const statements = readFileSync(join(directory, first), "utf8")
    .split("--> statement-breakpoint")
    .map((statement) => statement.trim())
    .filter(Boolean);
  expect(statements[0]).toMatch(
    new RegExp(`^CREATE SCHEMA (IF NOT EXISTS )?"${plugin}";`),
  );
});
