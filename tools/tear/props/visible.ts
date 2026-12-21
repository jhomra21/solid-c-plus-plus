import type { AppSpec, NodeSpec } from "../gen/spec.ts";

const FILLS = ["#d03030", "#30a040", "#3050d0", "#c0a020", "#a030c0", "#20a0b0"];

/**
 * A node with no fill, no size and no colour draws nothing, and most generated nodes are like that: a picture of them is the blank
 * one whatever the engine does ([non-blank-pictures]). Each node gets a fill and a minimum height in front of its own entries
 * (a later entry wins, so the generated ones still apply).
 */
export function visible(spec: AppSpec): AppSpec {
  const dress = <T extends { readonly kind: NodeSpec["kind"]; readonly style: NodeSpec["style"] }>(node: T, at: number): T => ({
    ...node,
    style: [{ key: "fill", value: FILLS[at % FILLS.length] ?? "#d03030" }, { key: "minHeight", value: 14 }, ...(node.kind === "Text" ? [{ key: "textColor", value: "#ffffff" }] : []), ...node.style],
  });

  return { nodes: spec.nodes.map(dress), edits: (spec.edits ?? []).map((raw, at) => (raw.node === undefined ? raw : { ...raw, node: dress(raw.node, at) })) };
}
