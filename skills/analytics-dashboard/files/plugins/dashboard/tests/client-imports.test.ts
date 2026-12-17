import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, test } from "vitest";

const pluginsRoot = fileURLToPath(new URL("../../", import.meta.url));
const plugins = readdirSync(pluginsRoot, { withFileTypes: true })
  .filter(
    (entry) =>
      entry.isDirectory() &&
      existsSync(join(pluginsRoot, entry.name, "plugin.ts")),
  )
  .map((entry) => entry.name)
  .sort();

// These modules perform server work through injected capabilities, so they
// need a boundary even when their imports are all client-safe or type-only.
const serverHelpers = new Set([
  "ad-spy/analysis.ts",
  "ad-spy/sources.ts",
  "ai-search/analyze.ts",
  "ai-search/engines.ts",
  "seo-research/lists.ts",
  "seo-research/search-console.ts",
  "seo-research/setup.ts",
  "seo-writer/brief.ts",
  "seo-writer/draft.ts",
]);

function runtimeImports(file: string) {
  const content = readFileSync(file, "utf8");
  const scripts = file.endsWith(".vue")
    ? [...content.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)]
        .map((match) => match[1])
        .join("\n")
    : content;
  const source = ts.createSourceFile(
    file,
    scripts,
    ts.ScriptTarget.Latest,
    false,
    file.endsWith(".vue") ? ts.ScriptKind.TS : undefined,
  );
  const imports: string[] = [];

  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const bindings = clause?.namedBindings;
      const onlyTypes =
        !clause?.name &&
        bindings &&
        ts.isNamedImports(bindings) &&
        bindings.elements.length > 0 &&
        bindings.elements.every((binding) => binding.isTypeOnly);
      if (
        !clause?.isTypeOnly &&
        !onlyTypes &&
        ts.isStringLiteral(node.moduleSpecifier)
      ) {
        imports.push(node.moduleSpecifier.text);
      }
    }
    if (
      ts.isExportDeclaration(node) &&
      !node.isTypeOnly &&
      !(
        node.exportClause &&
        ts.isNamedExports(node.exportClause) &&
        node.exportClause.elements.length > 0 &&
        node.exportClause.elements.every((binding) => binding.isTypeOnly)
      ) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      imports.push(node.moduleSpecifier.text);
    }
    if (ts.isCallExpression(node)) {
      const [specifier] = node.arguments;
      const importsModule =
        node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) &&
          node.expression.text === "require");
      if (importsModule) {
        imports.push(
          specifier && ts.isStringLiteralLike(specifier)
            ? specifier.text
            : "(dynamic module path)",
        );
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return imports;
}

function pluginSource(from: string, specifier: string) {
  const workspacePackage = /^@graphed-plugins\/([^/]+)(?:\/(.+))?$/.exec(
    specifier,
  );
  const target = specifier.startsWith(".")
    ? resolve(dirname(from), specifier)
    : workspacePackage &&
      resolve(
        pluginsRoot,
        workspacePackage[1],
        workspacePackage[2] ?? "plugin",
      );
  if (!target) return;
  const stem = target.replace(/\.[cm]?js$/, "");
  return [
    target,
    `${stem}.ts`,
    `${stem}.tsx`,
    `${stem}.vue`,
    join(stem, "index.ts"),
  ].find(
    (candidate) =>
      /\.(?:[cm]?[jt]sx?|vue)$/.test(candidate) && existsSync(candidate),
  );
}

function serverImports(file: string, ancestors: ReadonlySet<string>): string[] {
  if (ancestors.has(file)) return [];
  const chain = new Set(ancestors).add(file);

  const path = relative(pluginsRoot, file);
  if (
    serverHelpers.has(path) ||
    /^[^/]+\/(?:actions\/|queries\/|server\/|workflows\/|(?:plugin|tables|schema)\.ts$)/.test(
      path,
    )
  ) {
    return [path];
  }

  return runtimeImports(file).flatMap((specifier) => {
    if (
      /^(?:@graphed\/cloud-(?:sdk|runtime)|@workflow\/[^/]+|workflow|drizzle-orm)(?:\/|$)/.test(
        specifier,
      ) ||
      specifier.startsWith("node:") ||
      specifier === "(dynamic module path)"
    ) {
      return [`${path} → ${specifier}`];
    }
    const dependency = pluginSource(file, specifier);
    return dependency
      ? serverImports(dependency, chain).map(
          (violation) => `${path} → ${violation}`,
        )
      : [];
  });
}

test.each(plugins)("%s app imports only client-safe code", (plugin) => {
  const appRoot = join(pluginsRoot, plugin, "app");
  const violations = readdirSync(appRoot, {
    recursive: true,
    withFileTypes: true,
  })
    .filter(
      (entry) => entry.isFile() && /\.(?:[cm]?[jt]sx?|vue)$/.test(entry.name),
    )
    .flatMap((entry) =>
      serverImports(join(entry.parentPath, entry.name), new Set()),
    );
  expect(violations).toEqual([]);
});
