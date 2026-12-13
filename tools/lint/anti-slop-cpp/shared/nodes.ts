import { lineOfIndex } from "./lines.ts";

import type { CppNode, Diagnostic, SourceFile } from "./types.ts";

/** One-based line and column of the start of a node. */
export function diagnosticAt(rule: string, node: CppNode, message: string): Diagnostic {
  const { start } = node.range();

  return { line: start.line + 1, column: start.column + 1, rule, message };
}

/** A diagnostic at a character index of the file text, for rules that scan text. */
export function diagnosticAtIndex(file: SourceFile, rule: string, index: number, message: string): Diagnostic {
  const line = lineOfIndex(file, index);

  return { line: line + 1, column: index - (file.lineStarts[line] ?? 0) + 1, rule, message };
}

export function nodesOfKind(file: SourceFile, kinds: ReadonlySet<string>): CppNode[] {
  return file.nodes.filter((node) => kinds.has(node.kind()));
}

/** The nested declarator of a declarator node, however the grammar names it. */
export function declaratorOf(node: CppNode): CppNode | null {
  const named = node.field("declarator");

  if (named !== null) return named;

  return node.children().find((child) => child.kind().endsWith("declarator")) ?? null;
}

/** Strip any number of enclosing parentheses from an expression. */
export function unwrapParentheses(node: CppNode): CppNode {
  let current = node;

  while (current.kind() === "parenthesized_expression") {
    const inner = current.namedChildren().find((child) => child.kind() !== "comment");

    if (inner === undefined) return current;
    current = inner;
  }

  return current;
}
