import { leadingComments, allComments } from "../shared/comments.ts";
import { namedCastsIn } from "../shared/casts.ts";
import { diagnosticAt } from "../shared/nodes.ts";
import { endLineOf, startLineOf } from "../shared/lines.ts";

import type { NamedCast } from "../shared/casts.ts";
import type { CppNode, CppRule, Diagnostic, SourceFile } from "../shared/types.ts";

const RULE = "require-safety-comment-for-cast";

/** A `SAFETY:` marker that is not part of a longer word and is followed by a justification. */
const SAFETY_MARKER = /(?:^|[^\p{L}\p{N}_])SAFETY\s*:\s*\S/u;
const ALWAYS_UNSAFE: ReadonlySet<string> = new Set(["reinterpret_cast", "const_cast"]);

const POINTER_OR_REFERENCE: ReadonlySet<string> = new Set([
  "abstract_pointer_declarator",
  "abstract_reference_declarator",
]);

/** Parents whose children are statements or members; the child directly below one owns the comment. */
const STATEMENT_LISTS: ReadonlySet<string> = new Set([
  "translation_unit",
  "declaration_list",
  "compound_statement",
  "field_declaration_list",
  "case_statement",
  "preproc_if",
  "preproc_ifdef",
  "preproc_else",
  "preproc_elif",
]);

function commentBody(comment: CppNode): string {
  return comment
    .text()
    .replace(/^\/\/+/u, "")
    .replace(/^\/\*+/u, "")
    .replace(/\*+\/$/u, "");
}

function hasMarker(comment: CppNode): boolean {
  return SAFETY_MARKER.test(commentBody(comment));
}

function containsPointerOrReference(node: CppNode): boolean {
  return POINTER_OR_REFERENCE.has(node.kind()) || node.children().some(containsPointerOrReference);
}

/** Syntactic: a type alias that hides a pointer or reference is not seen. */
function needsJustification(cast: NamedCast): boolean {
  if (ALWAYS_UNSAFE.has(cast.name)) return true;

  return cast.name === "static_cast" && cast.targetType !== null && containsPointerOrReference(cast.targetType);
}

/** The statement or member that holds the cast, the node a comment above would document. */
function owningStatement(node: CppNode): CppNode {
  let current = node;

  for (let parent = current.parent(); parent !== null; parent = current.parent()) {
    if (STATEMENT_LISTS.has(parent.kind())) return current;
    current = parent;
  }

  return current;
}

function hasSameLineMarker(file: SourceFile, cast: CppNode, comments: readonly CppNode[]): boolean {
  const line = startLineOf(cast);

  return comments.some((comment) => startLineOf(comment) <= line && endLineOf(file, comment) >= line && hasMarker(comment));
}

function isJustified(file: SourceFile, cast: NamedCast, comments: readonly CppNode[]): boolean {
  const above = leadingComments(file, owningStatement(cast.node));

  return above.some(hasMarker) || hasSameLineMarker(file, cast.node, comments);
}

function check(file: SourceFile): Diagnostic[] {
  const comments = allComments(file);

  return namedCastsIn(file)
    .filter((cast) => needsJustification(cast) && !isJustified(file, cast, comments))
    .map((cast) =>
      diagnosticAt(
        RULE,
        cast.node,
        `Cast \`${cast.name}\` has no \`SAFETY:\` justification. State the invariant on the line above its statement or on the same line.`,
      ),
    );
}

/** Port of `anti-slop/require-safety-comment-for-type-assertion`. */
export const requireSafetyCommentForCastRule: CppRule = { name: RULE, check };
