import { readdirSync, readFileSync } from "node:fs";
import ts from "typescript";
import { expect, it } from "vitest";

it("preserves paid result receipts when invoking tools in workflow steps", () => {
  const workflows = new URL("../workflows/", import.meta.url);
  const violations: string[] = [];
  for (const file of readdirSync(workflows, {
    encoding: "utf8",
    recursive: true,
  })) {
    if (!file.endsWith(".ts")) continue;
    const source = ts.createSourceFile(
      file,
      readFileSync(new URL(file, workflows), "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    function visit(node: ts.Node, inStep = false, preservesReceipt = false) {
      if (
        ts.isBlock(node) &&
        ts.isFunctionLike(node.parent) &&
        node.statements.some(
          (statement) =>
            ts.isExpressionStatement(statement) &&
            ts.isStringLiteral(statement.expression) &&
            statement.expression.text === "use step",
        )
      )
        inStep = true;
      if (inStep && ts.isCallExpression(node)) {
        const callee = node.expression;
        if (ts.isIdentifier(callee) && callee.text === "preserveToolResult")
          preservesReceipt = true;
        if (
          !preservesReceipt &&
          ts.isPropertyAccessExpression(callee) &&
          ["llm", "call"].includes(callee.name.text) &&
          (callee.expression.getText(source) === "tools" ||
            (ts.isPropertyAccessExpression(callee.expression) &&
              callee.expression.name.text === "tools"))
        ) {
          const { line } = source.getLineAndCharacterOfPosition(
            node.getStart(),
          );
          violations.push(`${file}:${line + 1} ${callee.getText(source)}`);
        }
      }
      ts.forEachChild(node, (child) => visit(child, inStep, preservesReceipt));
    }
    visit(source);
  }
  expect(violations).toEqual([]);
});
