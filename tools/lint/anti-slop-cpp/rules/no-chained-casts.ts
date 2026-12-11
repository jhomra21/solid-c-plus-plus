import { readNamedCast } from "../shared/casts.ts";
import { diagnosticAt, unwrapParentheses } from "../shared/nodes.ts";

import type { NamedCast } from "../shared/casts.ts";
import { namedCastsIn } from "../shared/casts.ts";
import type { CppNode, CppRule, Diagnostic, SourceFile } from "../shared/types.ts";

const RULE = "no-chained-casts";

const MESSAGE =
  "This cast chain discards type evidence. Cast once from the original type, or parse the value at its boundary.";

function castsDirectly(cast: NamedCast): boolean {
  if (cast.operand === null) return false;

  return readNamedCast(unwrapParentheses(cast.operand)) !== null;
}

/** Whether an enclosing named cast takes this one as its operand, through any parentheses. */
function isOperandOfCast(node: CppNode): boolean {
  let child = node;
  let parent = child.parent();

  while (parent?.kind() === "parenthesized_expression") {
    child = parent;
    parent = child.parent();
  }

  if (parent?.kind() !== "argument_list") return false;
  const owner = parent.parent();

  return owner !== null && readNamedCast(owner) !== null;
}

function check(file: SourceFile): Diagnostic[] {
  return namedCastsIn(file)
    .filter((cast) => castsDirectly(cast) && !isOperandOfCast(cast.node))
    .map((cast) => diagnosticAt(RULE, cast.node, MESSAGE));
}

/** Port of `anti-slop/no-chained-type-assertions`. Reports only the outermost cast of a chain. */
export const noChainedCastsRule: CppRule = { name: RULE, check };
