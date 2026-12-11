import { lineText } from "../shared/lines.ts";
import { diagnosticAt } from "../shared/nodes.ts";
import { collectSequences } from "../shared/spacing-items.ts";
import { hasBlankLineBetween, requiresBlankLine } from "../shared/spacing-policy.ts";
import { lineEnding } from "../shared/source.ts";

import type { SpacingItem } from "../shared/spacing-items.ts";
import type { CppRule, Diagnostic, SourceFile, TextEdit } from "../shared/types.ts";

const RULE = "require-readable-spacing";
const MESSAGE = "Expected blank line before this statement.";

type Violation = { readonly previous: SpacingItem; readonly next: SpacingItem };

function findViolations(file: SourceFile): Violation[] {
  const violations: Violation[] = [];

  for (const { items, topLevel } of collectSequences(file)) {
    for (let index = 1; index < items.length; index += 1) {
      const previous = items[index - 1];
      const next = items[index];

      if (previous === undefined || next === undefined) continue;

      if (!requiresBlankLine(previous, next, topLevel)) continue;

      if (!hasBlankLineBetween(file, previous, next)) violations.push({ previous, next });
    }
  }

  return violations;
}

function check(file: SourceFile): Diagnostic[] {
  return findViolations(file).map(({ next }) => diagnosticAt(RULE, next.node, MESSAGE));
}

function editFor(file: SourceFile, { previous, next }: Violation): TextEdit | null {
  const eol = lineEnding(file.text);

  if (next.startLine > previous.endLine) {
    const at = file.lineStarts[previous.endLine + 1] ?? file.text.length;

    return { start: at, end: at, text: eol };
  }

  const nextStart = next.node.range().start.index;

  if (file.text.slice(previous.endIndex, nextStart).trim() !== "") return null;
  const indent = /^\s*/u.exec(lineText(file, previous.endLine))?.[0].replace(/[\r\n]/gu, "") ?? "";

  return { start: previous.endIndex, end: nextStart, text: eol + eol + indent };
}

function fix(file: SourceFile): TextEdit[] {
  const edits = new Map<number, TextEdit>();

  for (const violation of findViolations(file)) {
    const edit = editFor(file, violation);

    if (edit !== null) edits.set(edit.start, edit);
  }

  return [...edits.values()];
}

/** Whitespace-only port of the blank-line table of the JS `anti-slop/require-readable-spacing` rule. */
export const requireReadableSpacingRule: CppRule = { name: RULE, check, fix };
