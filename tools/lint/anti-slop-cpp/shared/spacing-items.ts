import { endLineOf, sameRange, startLineOf } from "./lines.ts";
import { leadingComments } from "./comments.ts";

import type { CppNode, SourceFile } from "./types.ts";

export type ItemKind = "include" | "using" | "prototype" | "function" | "class" | "binding" | "keyword" | "other";

export type SpacingItem = {
  readonly node: CppNode;
  readonly kind: ItemKind;
  readonly startLine: number;
  /** Last line of the statement, including a trailing `;` and trailing comments. */
  readonly endLine: number;
  /** Index just past the statement, its `;` and trailing comments. */
  readonly endIndex: number;
  readonly multiline: boolean;
  readonly blockLike: boolean;
  readonly documented: boolean;
};

export type Sequence = {
  readonly items: readonly SpacingItem[];
  /** Translation unit and namespace bodies, as opposed to function bodies. */
  readonly topLevel: boolean;
};

const KEYWORD_STATEMENTS: ReadonlySet<string> = new Set([
  "return_statement",
  "if_statement",
  "switch_statement",
  "try_statement",
  "for_statement",
  "for_range_loop",
  "while_statement",
  "do_statement",
]);

const PREPROCESSOR_BRANCHES: ReadonlySet<string> = new Set([
  "preproc_if",
  "preproc_ifdef",
  "preproc_else",
  "preproc_elif",
  "preproc_elifdef",
]);

const CLASS_LIKE: ReadonlySet<string> = new Set([
  "class_specifier",
  "struct_specifier",
  "union_specifier",
  "enum_specifier",
]);

/** Class and enum bodies list members, not statements, so their contents are not sequences. */
const MEMBER_LISTS: ReadonlySet<string> = new Set([
  "field_declaration_list",
  "enumerator_list",
  "initializer_list",
  "argument_list",
]);

function hasFunctionDeclarator(declaration: CppNode): boolean {
  let declarator = declaration.field("declarator");

  while (declarator !== null) {
    if (declarator.kind() === "function_declarator") return true;
    declarator =
      declarator.field("declarator") ??
      declarator.children().find((child) => child.kind().endsWith("declarator")) ??
      null;
  }

  return false;
}

function templateInner(node: CppNode): CppNode | null {
  return node.namedChildren().findLast((child) => child.kind() !== "comment") ?? null;
}

const SIMPLE_KINDS: ReadonlyMap<string, ItemKind> = new Map<string, ItemKind>([
  ["preproc_include", "include"],
  ["using_declaration", "using"],
  ["alias_declaration", "using"],
  ["function_definition", "function"],
  ["type_definition", "binding"],
]);

function classKind(node: CppNode): ItemKind {
  return node.children().some((child) => child.kind().endsWith("_list")) ? "class" : "binding";
}

function kindOfNode(node: CppNode): ItemKind {
  const kind = node.kind();
  const simple = SIMPLE_KINDS.get(kind);

  if (simple !== undefined) return simple;

  if (KEYWORD_STATEMENTS.has(kind)) return "keyword";

  if (kind === "declaration") return hasFunctionDeclarator(node) ? "prototype" : "binding";

  if (CLASS_LIKE.has(kind)) return classKind(node);

  if (kind === "template_declaration") {
    const inner = templateInner(node);

    return inner === null ? "other" : kindOfNode(inner);
  }

  return "other";
}

function lastSignificantLeaf(node: CppNode): CppNode {
  let current = node;

  for (;;) {
    const children = current.children().filter((child) => !(child.kind() === ";" && child.children().length === 0));
    const last = children.at(-1);

    if (last === undefined) return current;
    current = last;
  }
}

/** The statement ends in the `}` of a block, so what follows starts a new paragraph. */
function isBlockLike(node: CppNode): boolean {
  if (node.kind() === "do_statement") return node.field("body")?.kind() === "compound_statement";
  const leaf = lastSignificantLeaf(node);

  return leaf.kind() === "}" && leaf.parent()?.kind() === "compound_statement";
}

function buildItem(file: SourceFile, node: CppNode): SpacingItem {
  const startLine = startLineOf(node);
  const endLine = endLineOf(file, node);

  return {
    node,
    kind: kindOfNode(node),
    startLine,
    endLine,
    endIndex: node.range().end.index,
    multiline: startLine !== endLine,
    blockLike: isBlockLike(node),
    documented: leadingComments(file, node).length > 0,
  };
}

function extendItem(item: SpacingItem, file: SourceFile, node: CppNode): SpacingItem {
  return { ...item, endLine: Math.max(item.endLine, endLineOf(file, node)), endIndex: node.range().end.index };
}

function buildItems(file: SourceFile, children: readonly CppNode[]): SpacingItem[] {
  const items: SpacingItem[] = [];

  for (const child of children) {
    const kind = child.kind();
    const last = items.at(-1);

    const trailing =
      last !== undefined && (kind === ";" || (kind === "comment" && startLineOf(child) === last.endLine));

    if (trailing && last !== undefined) items[items.length - 1] = extendItem(last, file, child);
    else if (child.isNamed() && kind !== "comment" && kind !== "case_statement") items.push(buildItem(file, child));
  }

  return items;
}

function excludedFields(node: CppNode): CppNode[] {
  return ["name", "condition", "alternative"].flatMap((field) => {
    const found = node.field(field);

    return found === null ? [] : [found];
  });
}

function statementChildren(node: CppNode): CppNode[] {
  const kind = node.kind();
  const children = node.children();

  if (kind === "case_statement") {
    const colon = children.findIndex((child) => child.kind() === ":");

    return children.slice(colon + 1);
  }

  if (PREPROCESSOR_BRANCHES.has(kind)) {
    const excluded = excludedFields(node);

    return children.filter((child) => !excluded.some((skip) => sameRange(skip, child)));
  }

  return children.filter((child) => child.kind() !== "{" && child.kind() !== "}");
}

/** True or false for statement scopes, null for scopes whose contents are not statements. */
function scopeIsTopLevel(node: CppNode): boolean | null {
  for (let current: CppNode | null = node; current !== null; current = current.parent()) {
    const kind = current.kind();

    if (kind === "translation_unit" || kind === "declaration_list") return true;

    if (kind === "compound_statement" || kind === "case_statement") return false;

    if (MEMBER_LISTS.has(kind)) return null;
  }

  return null;
}

function isOwner(node: CppNode): boolean {
  const kind = node.kind();

  return (
    kind === "translation_unit" ||
    kind === "declaration_list" ||
    kind === "compound_statement" ||
    kind === "case_statement" ||
    PREPROCESSOR_BRANCHES.has(kind)
  );
}

function isSingleLineContainer(file: SourceFile, node: CppNode): boolean {
  const kind = node.kind();
  const isBlock = kind === "declaration_list" || kind === "compound_statement";

  return isBlock && startLineOf(node) === endLineOf(file, node);
}

/** Every run of sibling statements whose spacing is checked. */
export function collectSequences(file: SourceFile): Sequence[] {
  const sequences: Sequence[] = [];

  for (const node of file.nodes) {
    if (!isOwner(node) || isSingleLineContainer(file, node)) continue;
    const topLevel = scopeIsTopLevel(PREPROCESSOR_BRANCHES.has(node.kind()) ? (node.parent() ?? node) : node);

    if (topLevel === null) continue;
    sequences.push({ items: buildItems(file, statementChildren(node)), topLevel });
  }

  return sequences;
}
