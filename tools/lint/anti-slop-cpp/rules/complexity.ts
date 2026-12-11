import { diagnosticAt } from "../shared/nodes.ts";

import type { CppNode, CppRule, Diagnostic, SourceFile } from "../shared/types.ts";

const RULE = "complexity";
const MAX_COMPLEXITY = 10;

/** Scored separately; a nested one never adds to its parent. */
const FUNCTION_KINDS: ReadonlySet<string> = new Set(["function_definition", "lambda_expression"]);

/** A whole `switch` costs 1 however many cases it has ("modified" variant), so `case` is absent. */
const BRANCH_KINDS: ReadonlySet<string> = new Set([
  "if_statement",
  "for_statement",
  "for_range_loop",
  "while_statement",
  "do_statement",
  "catch_clause",
  "conditional_expression",
  "switch_statement",
]);

const LOGICAL_OPERATORS: ReadonlySet<string> = new Set(["&&", "||", "and", "or"]);

/** Only these parts of a function are scored. The declarator holds default arguments, which add nothing. */
const SCORED_PARTS: ReadonlySet<string> = new Set(["compound_statement", "field_initializer_list"]);

export type FunctionScore = {
  readonly node: CppNode;
  readonly name: string;
  readonly score: number;
};

function nodeCost(node: CppNode): number {
  const kind = node.kind();

  if (BRANCH_KINDS.has(kind)) return 1;

  if (kind !== "binary_expression") return 0;

  return LOGICAL_OPERATORS.has(node.field("operator")?.text() ?? "") ? 1 : 0;
}

function subtreeCost(node: CppNode): number {
  let total = nodeCost(node);

  for (const child of node.children()) {
    if (!FUNCTION_KINDS.has(child.kind())) total += subtreeCost(child);
  }

  return total;
}

function complexityOf(fn: CppNode): number {
  let total = 1;

  for (const part of fn.children()) {
    if (SCORED_PARTS.has(part.kind())) total += subtreeCost(part);
  }

  return total;
}

function nextDeclarator(declarator: CppNode): CppNode | null {
  return declarator.field("declarator") ?? declarator.children().find((child) => child.kind().endsWith("declarator")) ?? null;
}

function definitionName(fn: CppNode): string {
  let declarator = fn.field("declarator");

  while (declarator !== null && declarator.kind() !== "function_declarator") {
    declarator = nextDeclarator(declarator);
  }

  return declarator?.field("declarator")?.text() ?? "<anonymous>";
}

function functionName(fn: CppNode): string {
  if (fn.kind() === "function_definition") return definitionName(fn);
  const parent = fn.parent();

  return parent?.kind() === "init_declarator" ? (parent.field("declarator")?.text() ?? "<lambda>") : "<lambda>";
}

/** Score every function, method, constructor and lambda of a file. */
export function functionScores(file: SourceFile): FunctionScore[] {
  return file.nodes
    .filter((node) => FUNCTION_KINDS.has(node.kind()))
    .map((node) => ({ node, name: functionName(node), score: complexityOf(node) }));
}

function check(file: SourceFile): Diagnostic[] {
  return functionScores(file)
    .filter(({ score }) => score > MAX_COMPLEXITY)
    .map(({ node, name, score }) =>
      diagnosticAt(RULE, node, `function \`${name}\` has a complexity of ${score}. Maximum allowed is ${MAX_COMPLEXITY}.`),
    );
}

/** McCabe cyclomatic complexity, "modified" variant, counted the way Oxlint's `eslint/complexity` counts it. */
export const complexityRule: CppRule = { name: RULE, check };
