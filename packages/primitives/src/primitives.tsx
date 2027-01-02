import type { Child, PressHandler, SceneNode, Style, TextElementProps } from "@scx/solid";

/**
 * View, Text and Pressable: thin Solid components over the two intrinsics, so an app writes
 * `<View>` and `<Text>` and the tree has exactly the nodes it names (a view, a text, nothing
 * around them). They pass the element props of the intrinsics through and add nothing else; there
 * are no accessibility or motion props (plans/phase-2-design.md P13): the schema has none before
 * Phase 5, and the types refuse them.
 */

type ElementProps = {
  /** The stable name tests and tools find the node by (the schema's `key` prop). */
  key?: string;
  style?: Style;
  ref?: (node: SceneNode) => void;
  children?: Child;
};

export type ViewProps = ElementProps;

export type TextProps = ElementProps & {
  /** Whether lines break at the box width. Default "wrap". */
  wrap?: TextElementProps["textWrap"];
  /** Where lines are in the box. "start" and "end" follow the direction of the text. Default "start". */
  align?: TextElementProps["textAlign"];
  /** The most lines shown; 0, the default, is no cap. */
  maxLines?: number;
  /** What a line that leaves text out ends with. Default "clip". */
  overflow?: TextElementProps["textOverflow"];
  /** The base direction. "auto", the default, takes it from the first strong character of each paragraph. */
  direction?: TextElementProps["direction"];
};

export type PressableProps = ElementProps & {
  /** Called when a press (pointer down and up on this node, or inside it) ends on it. */
  onPress?: PressHandler;
  /** A disabled Pressable takes the press and runs nothing: it does not pass it on to an ancestor. */
  disabled?: boolean;
};

/** A box. Lays out its element children with flexbox. */
export function View(props: ViewProps) {
  return (
    <view key={props.key} style={props.style} ref={(node: SceneNode) => props.ref?.(node)}>
      {props.children}
    </view>
  );
}

/** Text, which wraps at its box unless `wrap` is "none". Its children are the text: a string, a number, or a signal of them. */
export function Text(props: TextProps) {
  return (
    <text
      key={props.key}
      style={props.style}
      textWrap={props.wrap}
      textAlign={props.align}
      maxLines={props.maxLines}
      textOverflow={props.overflow}
      direction={props.direction}
      ref={(node: SceneNode) => props.ref?.(node)}
    >
      {props.children}
    </text>
  );
}

/**
 * A view that takes presses. It always listens (the engine's LISTEN mask never changes with
 * `disabled`), and `disabled` is read when the press arrives, so toggling it writes no op and a
 * disabled one still takes the press instead of leaving it to an ancestor that listens.
 */
export function Pressable(props: PressableProps) {
  return (
    <view
      key={props.key}
      style={props.style}
      ref={(node: SceneNode) => props.ref?.(node)}
      onPress={() => {
        if (props.disabled !== true) props.onPress?.();
      }}
    >
      {props.children}
    </view>
  );
}
