import type { PressHandler } from "./events.ts";
import type { SceneNode } from "./shadow-tree.ts";
import type { Style } from "./style.ts";
import type { ENUMS } from "../../../schema/generated/schema.ts";

/**
 * The types TypeScript reads as the JSX namespace (jsx-runtime.ts re-exports this module as JSX).
 * TypeScript runs with jsx "preserve" and jsxImportSource "@scx/solid", so it only reads these; the
 * code that runs comes from the Solid compiler. Three elements exist, and every prop is a schema prop.
 */

export type Element = SceneNode;

/** What a child can be: text, a number, a node, or a list or accessor of them. */
export type Child = string | number | boolean | null | undefined | SceneNode | readonly Child[] | (() => Child);

type EnumName<Name extends keyof typeof ENUMS> = (typeof ENUMS)[Name][number];

export type ElementProps = {
  /** The stable name tests and tools find the node by (the schema's `key` prop). */
  key?: string;
  style?: Style;
  ref?: (node: SceneNode) => void;
  /** Called when a press (pointer down and up on this node) completes. */
  onPress?: PressHandler;
  children?: Child;
};

/** What only a text takes, by the schema's names. */
export type TextElementProps = ElementProps & {
  /** Whether lines break at the box width. Default "wrap". */
  textWrap?: EnumName<"textWrap">;
  /** Where lines are in the box. "start" and "end" follow the direction of the text. Default "start". */
  textAlign?: EnumName<"textAlign">;
  /** The most lines shown; 0 is no cap. */
  maxLines?: number;
  /** What a line that leaves text out ends with. Default "clip". */
  textOverflow?: EnumName<"textOverflow">;
  /** The base direction. "auto", the default, takes it from the first strong character of each paragraph. */
  direction?: EnumName<"direction">;
};

export type IntrinsicElements = {
  view: ElementProps;
  text: TextElementProps;
  /** No public component or events yet (Phase 3 M8). A child is refused when it is inserted. */
  text_input: ElementProps;
};

export type ElementChildrenAttribute = { children: Child };
