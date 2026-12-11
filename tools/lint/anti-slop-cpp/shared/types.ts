import type { CppNode } from "./cpp-node.ts";

export type { CppNode };

export type SourceFile = {
  readonly path: string;
  readonly text: string;
  readonly root: CppNode;
  /** Every node of the tree in document order. */
  readonly nodes: readonly CppNode[];
  /** Index of the first character of each line, zero-based. */
  readonly lineStarts: readonly number[];
};

export type Diagnostic = {
  readonly line: number;
  readonly column: number;
  readonly rule: string;
  readonly message: string;
};

export type TextEdit = {
  readonly start: number;
  readonly end: number;
  readonly text: string;
};

export type CppRule = {
  readonly name: string;
  readonly check: (file: SourceFile) => Diagnostic[];
  /** Whitespace-only edits that resolve the diagnostics of `check`. */
  readonly fix?: (file: SourceFile) => TextEdit[];
};
