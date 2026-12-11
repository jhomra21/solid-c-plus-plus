import type { SgNode } from "@ast-grep/napi";

export type NodePosition = { readonly line: number; readonly column: number; readonly index: number };

export type NodeRange = { readonly start: NodePosition; readonly end: NodePosition };

/** Thin wrapper over an ast-grep node. It exists because `SgNode.kind()` is typed `string | number`. */
export class CppNode {
  readonly #node: SgNode;

  constructor(node: SgNode) {
    this.#node = node;
  }

  kind(): string {
    return String(this.#node.kind());
  }

  text(): string {
    return this.#node.text();
  }

  isNamed(): boolean {
    return this.#node.isNamed();
  }

  isLeaf(): boolean {
    return this.#node.isLeaf();
  }

  range(): NodeRange {
    return this.#node.range();
  }

  parent(): CppNode | null {
    const parent = this.#node.parent();

    return parent === null ? null : new CppNode(parent);
  }

  /** The child that fills the named grammar field, such as `declarator` or `condition`. */
  field(name: string): CppNode | null {
    const child = this.#node.field(name);

    return child === null ? null : new CppNode(child);
  }

  children(): CppNode[] {
    return this.#node.children().map((child) => new CppNode(child));
  }

  namedChildren(): CppNode[] {
    return this.#node.namedChildren().map((child) => new CppNode(child));
  }
}
