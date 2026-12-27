import { gen } from "@anomaly/tear/pbt";

import type { Gen } from "@anomaly/tear/pbt";

import { resolveSpec } from "./edits.ts";
import type { Edit, RawEdit } from "./edits.ts";
import { childrenOf } from "./spec.ts";
import type { AppSpec, NodeSpec, StyleEntry } from "./spec.ts";

/**
 * Repaint apps (T5 part 3, rows G1 and G7): an app whose kept frame is wrong if one paint mark is missing, because no other change
 * of the same batch covers it. The general edit generator changes any prop of any node, so these situations are rare in it. An app
 * holds one to four of them side by side, so every run has many of each and a shrunk app keeps only the one that fails. The edits
 * are ordinary raw edits (gen/edits.ts), so every host runs them as it runs any other.
 */

const entry = (key: string, value: StyleEntry["value"]): StyleEntry => ({ key, value });

const box = (width: number, height: number, fill: string): readonly StyleEntry[] => [entry("width", width), entry("height", height), entry("fill", fill)];

const ROOT: NodeSpec = { parent: -1, kind: "View", style: [entry("fill", "#101418")] };

/** An edit of a part, on its node `node` (an index into the part's nodes). */
type Change =
  | { readonly node: number; readonly set: StyleEntry }
  | { readonly node: number; readonly text: string }
  | { readonly node: number; readonly reorder: true };

/** One situation: a subtree whose first node hangs under the root (parent -1), the others under earlier ones, in preorder. */
type Part = { readonly nodes: readonly NodeSpec[]; readonly changes: readonly Change[] };

const set = (node: number, key: string, value: StyleEntry["value"]): Change => ({ node, set: entry(key, value) });

const view = (parent: number, style: readonly StyleEntry[]): NodeSpec => ({ parent, kind: "View", style });

const size = gen.int({ min: 40, max: 90 });

/** A parent whose opacity changes over a child that stays as it is, one or two levels down. */
function fadedParent(): Gen<Part> {
  return gen
    .record({ width: size, height: size, deep: gen.bool(), first: gen.constantFrom(0.2, 0.5, 0.8), second: gen.constantFrom(undefined, 1, 0.35) })
    .map(({ width, height, deep, first, second }) => ({
      nodes: [view(-1, box(width, height, "#3050d0")), ...(deep ? [view(0, [entry("width", width), entry("height", height)])] : []), view(deep ? 1 : 0, box(width - 16, height - 16, "#c0a020"))],
      changes: [set(0, "opacity", first), ...(second === undefined ? [] : [set(0, "opacity", second)])],
    }));
}

/** A clipping node whose radius changes: the corners it cuts off its child change, and nothing else does. */
function roundedClip(): Gen<Part> {
  return gen
    .record({ width: size, height: size, before: gen.constantFrom(0, 4), after: gen.int({ min: 12, max: 20 }) })
    .map(({ width, height, before, after }) => ({
      nodes: [view(-1, [...box(width, height, "#202830"), entry("clip", true), entry("radius", before)]), view(0, box(width, height, "#d03030"))],
      changes: [set(0, "radius", after)],
    }));
}

/** A box outside the window, whose child a translate brings in and takes out: only the cached bounds of the box say where it draws. */
function culledArrives(): Gen<Part> {
  return gen
    .record({ left: gen.int({ min: 330, max: 400 }), into: gen.int({ min: 10, max: 200 }), back: gen.bool() })
    .map(({ left, into, back }) => ({
      nodes: [view(-1, [entry("positionType", "absolute"), entry("left", left), entry("top", 20), entry("width", 40), entry("height", 40)]), view(0, box(30, 30, "#30a040"))],
      changes: [set(1, "translateX", into - left), ...(back ? [set(1, "translateX", 0)] : [])],
    }));
}

/** A Text of a fixed size whose string changes: the layout stays, so only the text node's own mark repaints it. */
function sameSizeText(): Gen<Part> {
  return gen.record({ text: gen.constantFrom("WWWW", "MmMm", "8888"), next: gen.constantFrom("iiii", "HHHH", "1111") }).map(({ text, next }) => ({
    nodes: [{ parent: -1, kind: "Text", text, style: [entry("width", 120), entry("height", 24), entry("textColor", "#ffffff")] }],
    changes: [{ node: 0, text: next }],
  }));
}

/** Two boxes in the same place change their order: no rect changes, so only the mark of the move repaints them. */
function restacked(): Gen<Part> {
  return gen.record({ width: size, height: size }).map(({ width, height }) => {
    const over = (fill: string): NodeSpec => view(0, [...box(width, height, fill), entry("positionType", "absolute")]);

    return { nodes: [view(-1, [entry("width", width), entry("height", height)]), over("#d03030"), over("#30a040")], changes: [{ node: 0, reorder: true }] };
  });
}

/**
 * More paint marks in one batch than the tree keeps (kMaxPaintMarks, 1,024). The nodes are out of the flow and placed by their
 * margins, so all are inside the window, and a padding on their parent, whose own box stays, moves every one.
 */
function manyMoves(): Gen<Part> {
  return gen.int({ min: 1040, max: 1200 }).map((count) => ({
    nodes: [
      view(-1, [entry("width", 320), entry("height", 120)]),
      ...Array.from({ length: count }, (_unused, at) => view(0, [...box(1, 4, at % 2 === 0 ? "#d03030" : "#30a040"), entry("positionType", "absolute"), entry("marginLeft", at % 300), entry("marginTop", 8 * Math.floor(at / 300))])),
    ],
    changes: [set(0, "paddingLeft", 5)],
  }));
}

function partGen(): Gen<Part> {
  return gen.frequency<Part>([
    [3, fadedParent()],
    [3, roundedClip()],
    [3, culledArrives()],
    [3, sameSizeText()],
    [3, restacked()],
    [2, manyMoves()],
  ]);
}

/** The raw edit of a change, its node selector counted the way gen/edits.ts picks: the nodes are in preorder. */
function rawEdit(nodes: readonly NodeSpec[], at: number, change: Change): RawEdit {
  if ("set" in change) return { op: "style", a: at, b: 0, c: 0, entry: change.set, flag: true };

  if ("text" in change) return { op: "text", a: nodes.slice(0, at).filter((node) => node.kind === "Text").length, b: 0, c: 0, text: change.text };

  return { op: "reorder", a: nodes.slice(0, at).filter((_node, index) => childrenOf({ nodes }, index).length >= 2).length, b: 0, c: 0 };
}

/** The parts under one root, each in its place (a culled box keeps its own), and their edits one after another. */
function compose(parts: readonly Part[]): AppSpec {
  const nodes: NodeSpec[] = [ROOT];
  const placed: { readonly from: number; readonly part: Part }[] = [];

  for (const [slot, part] of parts.entries()) {
    const from = nodes.length;
    const [first, ...rest] = part.nodes;

    if (first === undefined) continue;
    const absolute = first.style.some((each) => each.key === "positionType");
    const place = absolute ? [] : [entry("positionType", "absolute"), entry("left", (slot % 2) * 150 + 8), entry("top", Math.floor(slot / 2) * 96 + 8)];

    nodes.push({ ...first, parent: 0, style: [...place, ...first.style] }, ...rest.map((node) => ({ ...node, parent: from + node.parent })));
    placed.push({ from, part });
  }

  return { nodes, edits: placed.flatMap(({ from, part }) => part.changes.map((change) => rawEdit(nodes, from + change.node, change))) };
}

export function paintAppGen(): Gen<AppSpec> {
  return gen.array(partGen(), { minLength: 1, maxLength: 4 }).map(compose);
}

type Seen = { readonly edit: Edit; readonly after: readonly NodeSpec[] };

function indexOf(nodes: readonly NodeSpec[], path: readonly number[]): number {
  return path.reduce((at, child) => childrenOf({ nodes }, at)[child] ?? at, 0);
}

function valueOf(node: NodeSpec | undefined, key: string): StyleEntry["value"] | undefined {
  return node?.style.findLast((each) => each.key === key)?.value;
}

function styleLabel(edit: Extract<Edit, { readonly op: "style" }>, after: readonly NodeSpec[]): string | undefined {
  const at = indexOf(after, edit.path);
  const parent = childrenOf({ nodes: after }, at).length > 0;

  if (edit.key === "opacity") return parent ? "paint:parent-opacity" : undefined;

  if (edit.key === "radius") return parent && valueOf(after[at], "clip") !== undefined ? "paint:clip-radius" : undefined;

  if (edit.key === "paddingLeft") return childrenOf({ nodes: after }, at).length > 1024 ? "paint:many" : undefined;

  return edit.key === "translateX" && after.some((node) => Number(valueOf(node, "left") ?? 0) >= 320) ? "paint:bounds" : undefined;
}

function paintLabel({ edit, after }: Seen): string | undefined {
  if (edit.op === "text") return "paint:text";

  if (edit.op === "style") return styleLabel(edit, after);

  if (edit.op !== "reorder") return undefined;
  const moved = childrenOf({ nodes: after }, indexOf(after, edit.parent));

  return moved.every((child) => valueOf(after[child], "positionType") === "absolute") && edit.parent.length > 0 ? "paint:restack" : undefined;
}

/** The repaint situations an app's edits make (coverage labels of the pixel rule). */
export function paintLabels(spec: AppSpec): readonly string[] {
  const { resolved, states } = resolveSpec(spec);

  return resolved.edits.flatMap((edit, at) => paintLabel({ edit, after: states[at + 1] ?? [] }) ?? []);
}
