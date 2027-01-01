/** Small tree dumps written by hand for the model's cases, in logical points. */
import { readDump } from "./tree-dump.ts";
import { expectedItems } from "./tree-model.ts";
import type { DumpElement, DumpProps, TextNode } from "./tree-dump.ts";
import type { BoxItem, Item, TextItem } from "./tree-model.ts";

type Box = readonly [number, number, number, number];

export function view([x, y, width, height]: Box, props: DumpProps = {}, ...children: readonly DumpElement[]): DumpElement {
  return { type: "view", rect: { x, y, width, height }, props, children };
}

export function text([x, y, width, height]: Box, string: string, props: DumpProps = {}): DumpElement {
  const child: TextNode = { type: "text_node", text: string };

  return { type: "text", rect: { x, y, width, height }, props, children: [child] };
}

/** The items of a 320 by 200 window with `children` under a root that paints nothing. The dump goes through its reader. */
export function items(scale: number, ...children: readonly DumpElement[]): Item[] {
  const root = view([0, 0, 320, 200], {}, ...children);

  // The root has no paint, so its optional box is left out of what the cases look at.
  return expectedItems(readDump(JSON.stringify(root)), { scale, width: 320 * scale, height: 200 * scale }).filter((item) => item.at !== "root");
}

export function boxesOf(found: readonly Item[]): BoxItem[] {
  return found.filter((item): item is BoxItem => item.kind !== "text");
}

export function textsOf(found: readonly Item[]): TextItem[] {
  return found.filter((item): item is TextItem => item.kind === "text");
}
