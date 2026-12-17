import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.dirname(import.meta.dirname);

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) return [];
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return sources(file);
    return /\.(ts|vue)$/.test(entry.name) ? [file] : [];
  });
}

describe("packaging", () => {
  // An installed plugin has no sibling folders: under pnpm each package sits
  // alone in the store, so a relative path into another plugin does not exist.
  it("reaches seo-research through its package, never a sibling path", () => {
    const offenders = sources(root).filter((file) =>
      /from\s+"(\.\.\/)+seo-research\//.test(readFileSync(file, "utf8")),
    );
    expect(offenders.map((file) => path.relative(root, file))).toEqual([]);
  });

  it("declares seo-research as a peer dependency", () => {
    const pkg = JSON.parse(
      readFileSync(path.join(root, "package.json"), "utf8"),
    ) as { peerDependencies: Record<string, string> };
    expect(pkg.peerDependencies).toHaveProperty(
      "@graphed-plugins/seo-research",
    );
  });
});
