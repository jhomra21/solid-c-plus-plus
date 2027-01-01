import type { PressHandler } from "./events.ts";
import type { SceneNode } from "./shadow-tree.ts";
import type { Style } from "./style.ts";

/**
 * The types TypeScript reads as the JSX namespace (jsx-runtime.ts re-exports this module as JSX).
 * TypeScript runs with jsx "preserve" and jsxImportSource "@scx/solid", so it only reads these; the
 * code that runs comes from the Solid compiler. Three elements exist, and every prop is a schema prop.
 */

export type Element = SceneNode;

/** What a child can be: text, a number, a node, or a list or accessor of them. */
export type Child = string | number | boolean | null | undefined | SceneNode | readonly Child[] | (() => Child);

export type ElementProps = {
  /** The stable name tests and tools find the node by (the schema's `key` prop). */
  key?: string;
  style?: Style;
  ref?: (node: SceneNode) => void;
  /** Called when a press (pointer down and up on this node) completes. */
  onPress?: PressHandler;
  children?: Child;
};

export type IntrinsicElements = {
  view: ElementProps;
  text: ElementProps;
  /** No public component or events yet (Phase 3 M8). A child is refused when it is inserted. */
  text_input: ElementProps;
};

export type ElementChildrenAttribute = { children: Child };
