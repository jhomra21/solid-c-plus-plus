import { isBlankLine } from "./lines.ts";

import type { SpacingItem } from "./spacing-items.ts";
import type { SourceFile } from "./types.ts";

function isSingleBinding(item: SpacingItem): boolean {
  return item.kind === "binding" && !item.multiline;
}

function isMultilineBinding(item: SpacingItem): boolean {
  return item.kind === "binding" && item.multiline;
}

/** Pairs that may stay grouped; these win over every requirement. */
function mayStayGrouped(previous: SpacingItem, next: SpacingItem): boolean {
  if (previous.kind === "include" && next.kind === "include") return true;

  if (previous.kind === "using" && next.kind === "using") return true;

  if (previous.kind === "prototype" && next.kind === "prototype") return true;

  return isSingleBinding(previous) && isSingleBinding(next) && !next.documented;
}

function isDefinition(item: SpacingItem): boolean {
  return item.kind === "function" || item.kind === "class";
}

function requiredInBlock(previous: SpacingItem, next: SpacingItem): boolean {
  return (
    isDefinition(previous) ||
    isDefinition(next) ||
    isMultilineBinding(previous) ||
    isMultilineBinding(next) ||
    next.kind === "keyword" ||
    previous.blockLike
  );
}

/** The blank-line table: see the rule README for the JS rule it ports. */
export function requiresBlankLine(previous: SpacingItem, next: SpacingItem, topLevel: boolean): boolean {
  if (mayStayGrouped(previous, next)) return false;

  return topLevel || requiredInBlock(previous, next);
}

/** A blank line anywhere between the statements counts, including between a comment and its statement. */
export function hasBlankLineBetween(file: SourceFile, previous: SpacingItem, next: SpacingItem): boolean {
  for (let line = previous.endLine + 1; line < next.startLine; line += 1) {
    if (isBlankLine(file, line)) return true;
  }

  return false;
}
