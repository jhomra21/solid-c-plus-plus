import { diagnosticAt } from "../shared/nodes.ts";

import type { CppRule, Diagnostic, SourceFile } from "../shared/types.ts";

const RULE = "no-mocking-framework";
const MOCK_MACRO = /^(?:MOCK_(?:CONST_)?METHOD\d*|EXPECT_CALL|ON_CALL)$/u;
const ADVICE = "Use a hand-written fake behind the interface, or an end-to-end test.";

function includeDiagnostics(file: SourceFile): Diagnostic[] {
  return file.nodes
    .filter((node) => node.kind() === "preproc_include" && (node.field("path")?.text().includes("gmock/") ?? false))
    .map((node) => diagnosticAt(RULE, node, `Mocking frameworks are banned. ${ADVICE}`));
}

/** Macro calls parse differently in class bodies and function bodies, so match the identifier token itself. */
function macroDiagnostics(file: SourceFile): Diagnostic[] {
  return file.nodes
    .filter((node) => node.isLeaf() && node.kind().endsWith("identifier") && MOCK_MACRO.test(node.text()))
    .map((node) => diagnosticAt(RULE, node, `Mocking macro \`${node.text()}\` is banned. ${ADVICE}`));
}

function check(file: SourceFile): Diagnostic[] {
  return [...includeDiagnostics(file), ...macroDiagnostics(file)];
}

/** Port of `anti-slop/no-module-mocking`. */
export const noMockingFrameworkRule: CppRule = { name: RULE, check };
