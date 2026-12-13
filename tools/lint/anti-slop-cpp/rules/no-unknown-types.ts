import { declaratorOf, diagnosticAt } from "../shared/nodes.ts";

import type { CppNode, CppRule, Diagnostic, SourceFile } from "../shared/types.ts";

const RULE = "no-unknown-types";
const POINTERS: ReadonlySet<string> = new Set(["pointer_declarator", "abstract_pointer_declarator"]);
const FUNCTION_DECLARATORS: ReadonlySet<string> = new Set(["function_declarator", "abstract_function_declarator"]);
const MAPS: ReadonlySet<string> = new Set(["map", "unordered_map", "flat_map"]);
const FUNCTION_LIKE: ReadonlySet<string> = new Set(["function_definition", "declaration", "field_declaration"]);

const PARAMETER = "a function parameter type";
const RETURN = "a function return type";
const ALIAS = "a type alias target";
const MAPPED = "a map mapped type";

/** The standard fixes the `void*` signatures of a replaced global `operator new` and `operator delete`, so they cannot name a concrete type. */
const ALLOCATION_FUNCTION = /^(?:::)?operator\s*(?:new|delete)\s*(?:\[\s*\])?$/u;

function isAllocationFunction(functionDeclarator: CppNode | null): boolean {
  return functionDeclarator !== null && FUNCTION_DECLARATORS.has(functionDeclarator.kind()) && ALLOCATION_FUNCTION.test(functionDeclarator.field("declarator")?.text() ?? "");
}

/** The function declarator of a declaration, below any pointer or reference declarators of its return type. */
function functionDeclaratorOf(declaration: CppNode): CppNode | null {
  for (let current = declaration.field("declarator"); current !== null; current = declaratorOf(current)) {
    if (FUNCTION_DECLARATORS.has(current.kind())) return current;
  }

  return null;
}

/** The declarator reaches a pointer before it reaches a function: `void* p`, but not `void (*f)(int)`. */
function pointsThrough(declarator: CppNode | null): boolean {
  for (let current = declarator; current !== null; current = declaratorOf(current)) {
    if (POINTERS.has(current.kind())) return true;

    if (FUNCTION_DECLARATORS.has(current.kind())) return false;
  }

  return false;
}

function unknownTypeName(type: CppNode | null, pointer: boolean): string | null {
  if (type === null) return null;

  if (type.kind() === "qualified_identifier" && type.text().replace(/^::/u, "") === "std::any") return "std::any";

  return type.kind() === "primitive_type" && type.text() === "void" && pointer ? "void*" : null;
}

function report(type: CppNode | null, pointer: boolean, position: string): Diagnostic[] {
  const name = unknownTypeName(type, pointer);

  if (type === null || name === null) return [];

  return [diagnosticAt(RULE, type, `Unknown type \`${name}\` used as ${position}. Use a concrete named type.`)];
}

function reportDescriptor(descriptor: CppNode | null, position: string): Diagnostic[] {
  if (descriptor === null) return [];

  return report(descriptor.field("type"), pointsThrough(descriptor.field("declarator")), position);
}

/** Pointer-ness of the return type of a function declaration, or null when it declares no function. */
function returnsPointer(declaration: CppNode): boolean | null {
  let pointer = false;

  for (let current = declaration.field("declarator"); current !== null; current = declaratorOf(current)) {
    const kind = current.kind();

    if (kind === "function_declarator") return pointer;

    if (POINTERS.has(kind)) pointer = true;
    else if (kind !== "reference_declarator") return null;
  }

  return null;
}

function reportReturn(declaration: CppNode): Diagnostic[] {
  const pointer = returnsPointer(declaration);

  if (pointer === null || isAllocationFunction(functionDeclaratorOf(declaration))) return [];

  return report(declaration.field("type"), pointer, RETURN);
}

function reportParameter(parameter: CppNode): Diagnostic[] {
  if (parameter.parent()?.kind() !== "parameter_list" || isAllocationFunction(parameter.parent()?.parent() ?? null)) return [];

  return report(parameter.field("type"), pointsThrough(parameter.field("declarator")), PARAMETER);
}

function isStdMap(templateType: CppNode): boolean {
  const owner = templateType.parent();
  const scope = owner?.kind() === "qualified_identifier" ? owner.field("scope")?.text() : undefined;

  return scope === "std" && MAPS.has(templateType.field("name")?.text() ?? "");
}

function reportMap(templateType: CppNode): Diagnostic[] {
  if (!isStdMap(templateType)) return [];

  const mapped = templateType
    .field("arguments")
    ?.namedChildren()
    .filter((child) => child.kind() === "type_descriptor")[1];

  return reportDescriptor(mapped ?? null, MAPPED);
}

function reportNode(node: CppNode): Diagnostic[] {
  const kind = node.kind();

  if (kind === "parameter_declaration" || kind === "optional_parameter_declaration") return reportParameter(node);

  if (FUNCTION_LIKE.has(kind)) return reportReturn(node);

  if (kind === "trailing_return_type") return reportDescriptor(node.namedChildren().find((child) => child.kind() === "type_descriptor") ?? null, RETURN);

  if (kind === "alias_declaration") return reportDescriptor(node.field("type"), ALIAS);

  if (kind === "type_definition") return report(node.field("type"), pointsThrough(node.field("declarator")), ALIAS);

  return kind === "template_type" ? reportMap(node) : [];
}

function check(file: SourceFile): Diagnostic[] {
  return file.nodes.flatMap(reportNode);
}

/** Port of `no-unknown-parameters`, `no-unknown-returns`, `no-unknown-type-aliases` and `no-unsafe-dictionary-type`. */
export const noUnknownTypesRule: CppRule = { name: RULE, check };
