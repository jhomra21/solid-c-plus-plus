import { codeText } from "../shared/code-text.ts";
import { diagnosticAt } from "../shared/nodes.ts";
import { isInRepoDirectory } from "../shared/repo-path.ts";

import type { CppNode, CppRule, Diagnostic, SourceFile } from "../shared/types.ts";

const RULE = "require-size-static-assert";

/** Headers whose structs reach the GPU or are hot (D-58 D). */
const GPU_HEADERS = "engine/gpu/include/";

/**
 * A field whose size is not the same on every target: a library type (`std::string`, `std::vector`), a pointer or reference,
 * `long`, `wchar_t` and the types sized like a pointer. A struct holding one has no size that one `static_assert` can pin for
 * Windows, macOS and WebAssembly (32-bit pointers) at once, so it is not asked for one.
 */
const FIXED_STD_TYPE = /^(?:u?int(?:8|16|32|64)_t|byte)$/u;
const TARGET_DEPENDENT_TYPE = /\b(?:size_t|ssize_t|ptrdiff_t|intptr_t|uintptr_t|long|wchar_t|auto)\b/u;

function isDataMember(field: CppNode): boolean {
  const declarator = field.field("declarator");
  const isStatic = field.children().some((child) => child.kind() === "storage_class_specifier");

  return declarator !== null && !isStatic && !declarator.kind().includes("function_declarator");
}

function usesTargetDependentType(field: CppNode): boolean {
  const typeText = field.field("type")?.text() ?? "";
  const declaratorText = field.field("declarator")?.text() ?? "";
  const library = [...typeText.matchAll(/\bstd::(\w+)/gu)].some((match) => !FIXED_STD_TYPE.test(match[1] ?? ""));

  return library || /[*&]/u.test(declaratorText) || /[*&]/u.test(typeText) || TARGET_DEPENDENT_TYPE.test(typeText);
}

function fieldsOf(struct: CppNode): CppNode[] {
  const body = struct.children().find((child) => child.kind() === "field_declaration_list");

  return (body?.children() ?? []).filter((child) => child.kind() === "field_declaration" && isDataMember(child));
}

function hasSizeAssert(file: SourceFile, name: string): boolean {
  const pattern = new RegExp(`static_assert\\s*\\(\\s*sizeof\\s*\\(\\s*(?:[\\w:]*::)?${name}\\s*\\)\\s*==`, "u");

  return pattern.test(codeText(file));
}

function namedStructs(file: SourceFile): { readonly node: CppNode; readonly name: string }[] {
  return file.nodes
    .filter((node) => node.kind() === "struct_specifier" && node.children().some((child) => child.kind() === "field_declaration_list"))
    .flatMap((node) => {
      const name = node.field("name")?.text();

      return name === undefined ? [] : [{ node, name }];
    });
}

function check(file: SourceFile): Diagnostic[] {
  if (!isInRepoDirectory(file.path, GPU_HEADERS)) return [];

  return namedStructs(file)
    .filter(({ node, name }) => !fieldsOf(node).some(usesTargetDependentType) && !hasSizeAssert(file, name))
    .map(({ node, name }) =>
      diagnosticAt(
        RULE,
        node,
        `Struct \`${name}\` in a GPU-facing header has no \`static_assert(sizeof(${name}) == N)\` in this file. Pin the size after the struct, and say what padding a new field adds (D-58 D).`,
      ),
    );
}

/** D-58 rule D. */
export const requireSizeStaticAssertRule: CppRule = { name: RULE, check };
