import { endLineOf, startLineOf } from "./lines.ts";

import type { CppNode, SourceFile } from "./types.ts";

/** Comments on separate lines directly above a node, nearest last. A comment trailing the previous statement is not one. */
export function leadingComments(file: SourceFile, node: CppNode): CppNode[] {
  const siblings = node.parent()?.children() ?? [];

  const position = siblings.findIndex(
    (sibling) => sibling.range().start.index === node.range().start.index && sibling.kind() === node.kind(),
  );

  const found: CppNode[] = [];

  for (let index = position - 1; index >= 0; index -= 1) {
    const sibling = siblings[index];

    if (sibling === undefined || sibling.kind() !== "comment") break;
    found.unshift(sibling);
  }

  return found.filter((comment) => !isTrailingOfPrevious(file, comment, siblings));
}

function isTrailingOfPrevious(file: SourceFile, comment: CppNode, siblings: readonly CppNode[]): boolean {
  const before = siblings.filter(
    (sibling) => sibling.kind() !== "comment" && sibling.range().end.index <= comment.range().start.index,
  );

  const previous = before.at(-1);

  return previous !== undefined && endLineOf(file, previous) === startLineOf(comment);
}

export function allComments(file: SourceFile): CppNode[] {
  return file.nodes.filter((node) => node.kind() === "comment");
}
