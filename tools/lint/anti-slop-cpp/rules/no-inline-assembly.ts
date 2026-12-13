import { isInRepoDirectory } from "../shared/repo-path.ts";
import { diagnosticAt } from "../shared/nodes.ts";

import type { CppNode, CppRule, Diagnostic, SourceFile } from "../shared/types.ts";

const RULE = "no-inline-assembly";

/** The one directory where intrinsics may live (D-58 B), each with a scalar reference and an E2E that compares both. */
const SIMD_DIRECTORY = "engine/simd/";

const ASM_KEYWORDS: ReadonlySet<string> = new Set(["asm", "__asm", "__asm__", "_asm"]);

/** Intrinsic headers: the x86 `*intrin.h` family (immintrin, xmmintrin, avx2intrin, MSVC's intrin.h), ARM's `arm_*.h`, WebAssembly SIMD and AltiVec. */
const INTRINSIC_HEADER = /#\s*include\s*[<"](?:[\w/]*\/)?(?:[a-z0-9_]*intrin0?|arm_[a-z0-9_]+|wasm_simd128|altivec)\.h[>"]/u;

/**
 * An assembler label renames a symbol and runs no code: `void f(int) __asm__("_name");`. It is a declaration whose asm
 * expression follows a declarator.
 */
function isAsmLabel(expression: CppNode): boolean {
  const parent = expression.parent();

  if (parent === null || (parent.kind() !== "declaration" && parent.kind() !== "field_declaration")) return false;
  const siblings = parent.children();
  const position = siblings.findIndex((sibling) => sibling.range().start.index === expression.range().start.index);
  const previous = siblings[position - 1];

  return previous !== undefined && previous.kind().endsWith("declarator");
}

function insideAsmLabel(node: CppNode): boolean {
  const parent = node.parent();

  return parent !== null && parent.kind() === "gnu_asm_expression" && isAsmLabel(parent);
}

function isAsmToken(node: CppNode): boolean {
  return node.isLeaf() && ASM_KEYWORDS.has(node.text()) && !insideAsmLabel(node);
}

function asmDiagnostics(file: SourceFile): Diagnostic[] {
  return file.nodes
    .filter(isAsmToken)
    .map((node) =>
      diagnosticAt(RULE, node, `Inline assembly (\`${node.text()}\`) is banned (D-58 B). Use portable C++, or an intrinsic in ${SIMD_DIRECTORY} with a scalar reference.`),
    );
}

function includeDiagnostics(file: SourceFile): Diagnostic[] {
  return file.nodes
    .filter((node) => node.kind() === "preproc_include" && INTRINSIC_HEADER.test(node.text()))
    .map((node) => diagnosticAt(RULE, node, `Intrinsic headers are allowed only in ${SIMD_DIRECTORY} (D-58 B).`));
}

function check(file: SourceFile): Diagnostic[] {
  // Inline assembly is banned everywhere, in engine/simd/ too: intrinsics are the only thing that directory is for.
  const headers = isInRepoDirectory(file.path, SIMD_DIRECTORY) ? [] : includeDiagnostics(file);

  return [...asmDiagnostics(file), ...headers];
}

/** D-58 rule B: no inline assembly anywhere, and intrinsic headers only under engine/simd/. */
export const noInlineAssemblyRule: CppRule = { name: RULE, check };
