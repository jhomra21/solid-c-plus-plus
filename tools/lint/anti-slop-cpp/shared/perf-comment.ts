import { allComments } from "./comments.ts";
import { endLineOf, startLineOf } from "./lines.ts";

import type { SourceFile } from "./types.ts";

/** A `PERF:` marker that is not part of a longer word and is followed by a reason. */
const PERF_MARKER = /(?:^|[^\p{L}\p{N}_])PERF\s*:\s*\S/u;

/** What a branch hint must cite: a profile, or an artifact under `artifacts/`. */
const PROFILE_REFERENCE = /\bprofile\b|\bprofiled\b|\bartifacts\//iu;

function commentTextByLine(file: SourceFile): Map<number, string> {
  const byLine = new Map<number, string>();

  for (const comment of allComments(file)) {
    for (let line = startLineOf(comment); line <= endLineOf(file, comment); line += 1) {
      byLine.set(line, `${byLine.get(line) ?? ""}\n${comment.text()}`);
    }
  }

  return byLine;
}

const cache = new WeakMap<SourceFile, Map<number, string>>();

function commentsOf(file: SourceFile): Map<number, string> {
  const cached = cache.get(file);

  if (cached !== undefined) return cached;
  const made = commentTextByLine(file);

  cache.set(file, made);

  return made;
}

/**
 * The text of the comments that justify code on `line` (zero-based): comments on that line, and the unbroken run of comment-only
 * lines directly above it. A blank line or a line of code ends the run.
 */
function justifyingComments(file: SourceFile, line: number): string {
  const comments = commentsOf(file);
  const lines = [comments.get(line) ?? ""];

  for (let above = line - 1; above >= 0 && comments.has(above); above -= 1) {
    const code = file.text.slice(file.lineStarts[above] ?? 0, file.lineStarts[above + 1] ?? file.text.length);

    if (!code.trimStart().startsWith("/") && !code.trimStart().startsWith("*")) break;
    lines.push(comments.get(above) ?? "");
  }

  return lines.join("\n");
}

/** True when a `PERF:` comment with a reason is on `line` or in the comment block just above it. */
export function hasPerfComment(file: SourceFile, line: number): boolean {
  return PERF_MARKER.test(justifyingComments(file, line));
}

/** True when that comment also points at a profile or at `artifacts/`. */
export function hasPerfProfileComment(file: SourceFile, line: number): boolean {
  const text = justifyingComments(file, line);

  return PERF_MARKER.test(text) && PROFILE_REFERENCE.test(text);
}
