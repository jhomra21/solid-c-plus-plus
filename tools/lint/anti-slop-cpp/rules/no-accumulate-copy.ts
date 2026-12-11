import { diagnosticAt, unwrapParentheses } from "../shared/nodes.ts";

import type { CppNode, CppRule, Diagnostic, SourceFile } from "../shared/types.ts";

const RULE = "no-accumulate-copy";
const CALLEES: ReadonlySet<string> = new Set(["std::accumulate", "std::reduce"]);

const STRING_LITERALS: ReadonlySet<string> = new Set([
  "string_literal",
  "raw_string_literal",
  "concatenated_string",
]);

const CONTAINERS: ReadonlySet<string> = new Set(
  [
    "string",
    "wstring",
    "u8string",
    "u16string",
    "u32string",
    "basic_string",
    "vector",
    "deque",
    "list",
    "forward_list",
    "set",
    "multiset",
    "map",
    "multimap",
    "unordered_set",
    "unordered_multiset",
    "unordered_map",
    "unordered_multimap",
    "flat_set",
    "flat_multiset",
    "flat_map",
    "flat_multimap",
  ].map((name) => `std::${name}`),
);

function calleeName(call: CppNode): string {
  return (call.field("function")?.text() ?? "").replace(/^::/u, "");
}

/** Index of the initial value: `std::reduce` may take an execution policy first. */
function initialValueIndex(callee: string, args: readonly CppNode[]): number {
  const hasPolicy = callee === "std::reduce" && (args[0]?.text().startsWith("std::execution::") ?? false);

  return hasPolicy ? 3 : 2;
}

function typeName(node: CppNode | null): string {
  return (node?.text() ?? "").replace(/^::/u, "").split("<")[0]?.trim() ?? "";
}

/** `std::string{}`, `std::vector<int>()`, `"text"` and similar. Names held in variables are not seen. */
function isContainerConstruction(value: CppNode): boolean {
  const node = unwrapParentheses(value);

  if (STRING_LITERALS.has(node.kind())) return true;

  if (node.kind() === "compound_literal_expression") return CONTAINERS.has(typeName(node.field("type")));

  return node.kind() === "call_expression" && CONTAINERS.has(typeName(node.field("function")));
}

function copiesAccumulator(call: CppNode): boolean {
  const callee = calleeName(call);

  if (!CALLEES.has(callee)) return false;
  const args = call.field("arguments")?.namedChildren() ?? [];
  const initial = args[initialValueIndex(callee, args)];

  return initial !== undefined && isContainerConstruction(initial);
}

function check(file: SourceFile): Diagnostic[] {
  return file.nodes
    .filter((node) => node.kind() === "call_expression" && copiesAccumulator(node))
    .map((node) =>
      diagnosticAt(
        RULE,
        node,
        `\`${calleeName(node)}\` starts from a container or string, so every step copies or grows the accumulator. Fill one local container in a loop instead.`,
      ),
    );
}

/**
 * Port of `anti-slop/no-reduce-accumulator-copy` and `oxc/no-accumulating-spread`.
 * Syntactic and incomplete: it only sees a container or string built in the argument itself,
 * not one held in a variable, an alias or a user-defined type.
 */
export const noAccumulateCopyRule: CppRule = { name: RULE, check };
