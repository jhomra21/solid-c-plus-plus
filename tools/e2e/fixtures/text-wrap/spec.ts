import type { Style, TextElementProps } from "@scx/solid";

/** The props only a text takes; null takes one off again. */
export type TextProps = { readonly [Name in "textWrap" | "textAlign" | "maxLines" | "textOverflow" | "direction"]?: TextElementProps[Name] | null };

/** What a step can change on a node. What it does not name stays. */
export type Patch = {
  readonly style?: { readonly [Name in keyof Style]?: Style[Name] | null };
  readonly props?: TextProps;
  /** One text node for each. */
  readonly text?: readonly string[];
  /** The node is taken out of the tree, or put in again as a new one. */
  readonly gone?: boolean;
};

export type NodeSpec = Patch & { readonly type: "view" | "text"; readonly key: string; readonly children?: readonly NodeSpec[] };

/** Patches by the key of the node. */
export type Step = Readonly<Record<string, Patch>>;

export type AppSpec = {
  readonly root: NodeSpec;
  readonly steps: readonly Step[];
  /** How many of the steps the first frame has: a fresh tree for the state that an app was edited to. */
  readonly start: number;
};

/** A node after the first `count` steps. */
export function patched(node: NodeSpec, steps: readonly Step[], count: number): Patch {
  const patches: readonly Patch[] = [node, ...steps.slice(0, count).flatMap((step) => step[node.key] ?? [])];
  const style: Patch["style"] = Object.assign({}, ...patches.map((patch) => patch.style));
  const props: TextProps = Object.assign({}, ...patches.map((patch) => patch.props));

  return Object.assign({}, ...patches, { style, props });
}
