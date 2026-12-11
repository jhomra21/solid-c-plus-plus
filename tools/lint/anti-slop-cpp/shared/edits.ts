import type { TextEdit } from "./types.ts";

/** Apply non-overlapping edits. Later edits are applied first so earlier offsets stay valid. */
export function applyEdits(text: string, edits: readonly TextEdit[]): string {
  const ordered = edits.toSorted((left, right) => right.start - left.start);
  let result = text;

  for (const edit of ordered) {
    result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
  }

  return result;
}
