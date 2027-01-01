import { resolveSpec } from "./edits.ts";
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

  const set = (node.props ?? []).map((entry) => `setProp(node, ${JSON.stringify(entry.key)}, ${JSON.stringify(entry.value)}); `).join("");
  // The primitives pass no other element prop through, so each is set where the node is made, as gen-app sets it.
  const ref = set === "" ? "" : ` ref={(node) => { ${set}}}`;

  return `${key} style={${JSON.stringify(style)}}${ref}`;
}

function element(spec: AppSpec, index: number, depth: number): string {
  const node = spec.nodes[index];

  if (node === undefined) throw new Error(`print-app: no node ${index}`);
  const pad = INDENT.repeat(depth);
  const tag = node.kind === "TextInput" ? "text_input" : node.kind;
  const open = `<${tag}${attributes(node)}`;

  if (node.kind === "Text") return `${pad}${open}>{${JSON.stringify(node.text ?? "")}}</Text>`;
  const children = childrenOf(spec, index);

  if (children.length === 0) return `${pad}${open} />`;

  return [`${pad}${open}>`, ...children.map((child) => element(spec, child, depth + 1)), `${pad}</${tag}>`].join("\n");
}

/** The edits of a spec as comment lines: what an app does after it mounted, in order, with the usage. */
function printEdits(spec: AppSpec): readonly string[] {
  const { edits } = resolveSpec(spec).resolved;

  if (edits.length === 0) return [];

  return [
    "",
    `// ${edits.length} edit(s) run after the mount, one at a time, each followed by a frame. Paths are child indices from the root.`,
    "// Usage: tools/tear/app/gen-app.tsx applies them (scxNextEdit); on the native host: {\"step\":\"call\",\"fn\":\"scxNextEdit\"} per edit.",
    ...edits.map((edit, index) => `// ${index + 1}. ${JSON.stringify(edit)}`),
  ];
}

/** The source of `app.tsx`. */
export function printApp(spec: AppSpec): string {
  return [
    spec.nodes.some((node) => node.props !== undefined) ? 'import { render, setProp } from "@scx/solid";' : 'import { render } from "@scx/solid";',
    'import { Pressable, Text, View } from "@scx/primitives";',
    "",
    "render(() => (",
    element(spec, 0, 1),
    "));",
    ...printEdits(spec),
    "",
  ].join("\n");
}

/** The source of `script.json`: the run writes the tree where the host is told to. */
export function printScript(treePath: string): string {
  return `${JSON.stringify([{ step: "tree", path: treePath }], null, 2)}\n`;
}
