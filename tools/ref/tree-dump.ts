/**
 * Reads the tree dump of `--tree` (schema/generated/tree-dump.schema.json) for the model of what paint must emit. A prop the model
 * has neither a rule nor a reason to ignore is refused, so a new prop cannot change the picture unnoticed.
 */

export type DumpRect = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };

export type DumpProps = Readonly<Record<string, number | string>>;

export type TextNode = { readonly type: "text_node"; readonly text: string };

export type DumpElement = { readonly type: "view" | "text"; readonly rect: DumpRect; readonly props: DumpProps; readonly children: readonly (DumpElement | TextNode)[] };

/** Props that only move rects, which the dump already holds, or that no instance field depends on. */
const IN_THE_RECT = [
  "width", "height", "width_percent", "height_percent", "min_width", "min_height", "max_width", "max_height", "flex_direction",
  "flex_grow", "flex_shrink", "flex_basis", "gap", "padding_top", "padding_right", "padding_bottom", "margin", "margin_left",
  "margin_top", "margin_right", "margin_bottom", "align_items", "align_self", "justify_content", "position_type", "left", "top",
  "right", "bottom", "font_weight", "key",
];

/** Props the model reads. */
const READ = [
  "padding", "padding_left", "fill", "radius", "text_color", "font_size", "line_height", "translate_x", "translate_y", "fill_level",
  "border_width", "border_color", "radius_top_left", "radius_top_right", "radius_bottom_right", "radius_bottom_left", "gradient_to",
  "gradient_angle", "gradient_from_stop", "gradient_to_stop", "shadow_color", "shadow_x", "shadow_y", "shadow_blur", "shadow_spread",
  "opacity", "clip", "scale", "scale_x", "scale_y", "origin_x", "origin_y",
];

const KNOWN: ReadonlySet<string> = new Set([...IN_THE_RECT, ...READ]);

function check(node: DumpElement | TextNode): void {
  if (node.type === "text_node") return;

  if (node.type !== "view" && node.type !== "text") throw new Error(`the dump has an element type the model does not know: ${String(node.type)}`);
  const unknown = Object.keys(node.props).find((name) => !KNOWN.has(name));

  if (unknown !== undefined) throw new Error(`the dump has a prop the model has no rule for: ${unknown}`);

  for (const child of node.children) check(child);
}

export function readDump(json: string): DumpElement {
  // SAFETY: the dump is written by engine/tree/src/dump.cc to the schema named above; what the model depends on is checked here.
  const root = JSON.parse(json) as DumpElement;

  if (root.type !== "view" && root.type !== "text") throw new Error("the dump's root is not an element");
  check(root);

  return root;
}
