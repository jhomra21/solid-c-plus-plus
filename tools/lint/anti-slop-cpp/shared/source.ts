import { parse, registerDynamicLanguage } from "@ast-grep/napi";
import cpp from "@ast-grep/lang-cpp";

import { CppNode } from "./cpp-node.ts";

import type { SourceFile } from "./types.ts";

registerDynamicLanguage({ cpp });

function collectNodes(node: CppNode, into: CppNode[]): void {
  into.push(node);

  for (const child of node.children()) collectNodes(child, into);
}

function computeLineStarts(text: string): number[] {
  const starts = [0];

  for (let index = text.indexOf("\n"); index !== -1; index = text.indexOf("\n", index + 1)) {
    starts.push(index + 1);
  }

  return starts;
}

/** Parse C++ text with tree-sitter-cpp. Headers parse as C++ too. */
export function parseSource(path: string, text: string): SourceFile {
  const root = new CppNode(parse("cpp", text).root());
  const nodes: CppNode[] = [];
  collectNodes(root, nodes);

  return { path, text, root, nodes, lineStarts: computeLineStarts(text) };
}

/** Dominant line ending of the file, used when a fix inserts a line. */
export function lineEnding(text: string): string {
  return text.includes("\r\n") ? "\r\n" : "\n";
}
