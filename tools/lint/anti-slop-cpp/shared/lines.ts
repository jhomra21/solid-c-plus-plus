import type { CppNode, SourceFile } from "./types.ts";

/** Zero-based line holding the character at `index`. */
export function lineOfIndex(file: SourceFile, index: number): number {
  let low = 0;
  let high = file.lineStarts.length - 1;

  while (low < high) {
    const middle = Math.ceil((low + high) / 2);

    if ((file.lineStarts[middle] ?? 0) <= index) low = middle;
    else high = middle - 1;
  }

  return low;
}

/** Zero-based line of the last character of a node. Preprocessor nodes include their newline. */
export function endLineOf(file: SourceFile, node: CppNode): number {
  const { start, end } = node.range();

  return lineOfIndex(file, Math.max(start.index, end.index - 1));
}

export function startLineOf(node: CppNode): number {
  return node.range().start.line;
}

export function lineText(file: SourceFile, line: number): string {
  const start = file.lineStarts[line] ?? file.text.length;
  const next = file.lineStarts[line + 1] ?? file.text.length;

  return file.text.slice(start, next);
}

export function isBlankLine(file: SourceFile, line: number): boolean {
  return lineText(file, line).trim() === "";
}

export function sameRange(left: CppNode, right: CppNode): boolean {
  const a = left.range();
  const b = right.range();

  return a.start.index === b.start.index && a.end.index === b.end.index;
}
