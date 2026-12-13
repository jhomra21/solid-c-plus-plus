import type { SourceFile } from "./types.ts";

/** Nodes whose text is not code: a rule that scans text must not see a name that only a comment or a string mentions. */
const NON_CODE_KINDS: ReadonlySet<string> = new Set(["comment", "string_literal", "raw_string_literal", "char_literal"]);

const cache = new WeakMap<SourceFile, string>();

function blanked(text: string): string {
  return text.replaceAll(/[^\r\n]/gu, " ");
}

function nonCodeRanges(file: SourceFile): { readonly start: number; readonly end: number }[] {
  return file.nodes
    .filter((node) => NON_CODE_KINDS.has(node.kind()))
    .map((node) => ({ start: node.range().start.index, end: node.range().end.index }))
    .toSorted((left, right) => left.start - right.start);
}

/**
 * The file's text with every comment, string literal and character literal replaced by spaces.
 * Offsets and line breaks are unchanged, so an index into it is an index into `file.text`.
 */
export function codeText(file: SourceFile): string {
  const cached = cache.get(file);

  if (cached !== undefined) return cached;
  let result = "";
  let cursor = 0;

  for (const { start, end } of nonCodeRanges(file)) {
    if (end <= cursor) continue;
    result += file.text.slice(cursor, start) + blanked(file.text.slice(start, end));
    cursor = end;
  }

  result += file.text.slice(cursor);
  cache.set(file, result);

  return result;
}
