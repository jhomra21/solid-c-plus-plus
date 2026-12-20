import { childrenOf } from "./spec.ts";
import type { AppSpec, NodeSpec } from "./spec.ts";

/**
 * Writes a spec as an ordinary Solid app: `app.tsx` (JSX, the primitives, literal styles and text) and `script.json` (one tree
 * step). A person can read it, run it with `scx dev`, and paste it into a bug report. It builds the same tree as gen-app does, by
 * the compiled-template path instead of the interpreter's, so a printed app that differs from the interpreter is a finding
 * (tools/tear/README.md, T1 row [printed-equals-interpreter]).
 */

const INDENT = "  ";

function attributes(node: NodeSpec): string {
  const key = node.key === undefined ? "" : ` key=${JSON.stringify(node.key)}`;
  const style = Object.fromEntries(node.style.map((entry) => [entry.key, entry.value]));

  return `${key} style={${JSON.stringify(style)}}`;
}

function element(spec: AppSpec, index: number, depth: number): string {
  const node = spec.nodes[index];

  if (node === undefined) throw new Error(`print-app: no node ${index}`);
  const pad = INDENT.repeat(depth);
  const open = `<${node.kind}${attributes(node)}`;

  if (node.kind === "Text") return `${pad}${open}>{${JSON.stringify(node.text ?? "")}}</Text>`;
  const children = childrenOf(spec, index);

  if (children.length === 0) return `${pad}${open} />`;

  return [`${pad}${open}>`, ...children.map((child) => element(spec, child, depth + 1)), `${pad}</${node.kind}>`].join("\n");
}

/** The source of `app.tsx`. */
export function printApp(spec: AppSpec): string {
  return [
    'import { render } from "@scx/solid";',
    'import { Pressable, Text, View } from "@scx/primitives";',
    "",
    "render(() => (",
    element(spec, 0, 1),
    "));",
    "",
  ].join("\n");
}

/** The source of `script.json`: the run writes the tree where the host is told to. */
export function printScript(treePath: string): string {
  return `${JSON.stringify([{ step: "tree", path: treePath }], null, 2)}\n`;
}
