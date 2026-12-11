import type { CppNode, SourceFile } from "./types.ts";

const NAMED_CASTS: ReadonlySet<string> = new Set([
  "static_cast",
  "const_cast",
  "reinterpret_cast",
  "dynamic_cast",
]);

export type NamedCast = {
  readonly node: CppNode;
  readonly name: string;
  readonly targetType: CppNode | null;
  readonly operand: CppNode | null;
};

function castName(callee: CppNode | null): string | null {
  if (callee === null || callee.kind() !== "template_function") return null;
  const name = callee.field("name")?.text() ?? "";

  return NAMED_CASTS.has(name) ? name : null;
}

function castTarget(callee: CppNode | null): CppNode | null {
  const types = callee?.field("arguments")?.namedChildren() ?? [];

  return types.find((child) => child.kind() === "type_descriptor") ?? null;
}

/** Read `static_cast<T>(x)` and its siblings. The grammar parses them as calls of a template function. */
export function readNamedCast(node: CppNode): NamedCast | null {
  if (node.kind() !== "call_expression") return null;
  const callee = node.field("function");
  const name = castName(callee);

  if (name === null) return null;
  const operand = node.field("arguments")?.namedChildren()[0] ?? null;

  return { node, name, targetType: castTarget(callee), operand };
}

export function namedCastsIn(file: SourceFile): NamedCast[] {
  const casts: NamedCast[] = [];

  for (const node of file.nodes) {
    const cast = readNamedCast(node);

    if (cast !== null) casts.push(cast);
  }

  return casts;
}
