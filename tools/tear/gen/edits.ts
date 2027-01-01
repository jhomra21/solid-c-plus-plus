import { bitsOf, propInfo } from "../../../packages/solid/src/props.ts";
import { expandStyle } from "../../../packages/solid/src/shorthand.ts";

import { ELEMENT_OF, childrenOf, isLeaf } from "./spec.ts";
import { SCHEMA_TABLES, takes, takesProp } from "./tables.ts";
import type { AppSpec, NodeSpec, Primitive, StyleEntry } from "./spec.ts";
import type { Json } from "./values.ts";

/**
 * Edits (tear T2): what an app does after it mounted. A generated edit is raw (an operation and three whole numbers that pick its
 * nodes against the tree as it is when the edit runs), so every shrunk list of edits is a valid list. resolveSpec() runs the raw
 * edits on a model of the tree and gives the concrete ones (paths, indices, the style after the edit) and the spec the tree should
 * end as. Hosts get the resolved spec, so all of them apply the same steps and the model's own rules are the one place the
 * selectors mean something. Concrete edits are what gen-app applies through signals, what scx-gen applies through the reconciler,
 * and what a printed app lists.
 */

export type Path = readonly number[];

export type EditOp = "insert" | "remove" | "move" | "reorder" | "style" | "text" | "swap" | "press" | "refused" | "undo";

/** The operations the edit generator draws. `undo` is only written by a rule that wants to return to where it started. */
export const EDIT_OPS: readonly Exclude<EditOp, "undo">[] = ["insert", "remove", "move", "reorder", "style", "text", "swap", "press", "refused"];

/** An insert the package has to refuse: into the node's own subtree, before an anchor of another parent, or of a removed node. */
export type Refused = "cycle" | "anchor" | "dead";

const REFUSALS: readonly Refused[] = ["cycle", "anchor", "dead"];

/** A node to insert: a leaf (it has no children). */
export type NodeInit = { readonly kind: Primitive; readonly key?: string; readonly style: readonly StyleEntry[]; readonly props?: readonly StyleEntry[]; readonly text?: string };

export type RawEdit = {
  readonly op: EditOp;
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly node?: NodeInit;
  readonly entry?: StyleEntry;
  readonly text?: string;
  readonly flag?: boolean;
};

export type Edit =
  | { readonly op: "insert"; readonly parent: Path; readonly at: number; readonly node: NodeInit }
  | { readonly op: "remove"; readonly path: Path }
  | { readonly op: "move"; readonly from: Path; readonly parent: Path; readonly at: number }
  | { readonly op: "reorder"; readonly parent: Path; readonly order: readonly number[] }
  | { readonly op: "style"; readonly path: Path; readonly key: string; readonly value: Json; readonly set: boolean; readonly style: readonly StyleEntry[] }
  /** `times`: the node takes `text` that many times over. The app makes a long text itself, because a host that sends it spends seconds on the launch script. */
  | { readonly op: "text"; readonly path: Path; readonly text: string; readonly times?: number }
  /** `style` and `props` are there when the new element type does not take some the node had: what is left. */
  | { readonly op: "swap"; readonly path: Path; readonly kind: Primitive; readonly text?: string; readonly style?: readonly StyleEntry[]; readonly props?: readonly StyleEntry[] }
  | { readonly op: "press"; readonly path: Path; readonly handler: boolean; readonly disabled: boolean }
  | { readonly op: "refused"; readonly kind: "cycle"; readonly parent: Path; readonly node: Path }
  | { readonly op: "refused"; readonly kind: "anchor"; readonly parent: Path; readonly node: Path; readonly anchor: Path }
  /** `dead` counts the nodes removed so far, oldest first. */
  | { readonly op: "refused"; readonly kind: "dead"; readonly parent: Path; readonly dead: number };

/** What the hosts run: the nodes as mounted, then the concrete edits in order. */
export type Resolved = { readonly nodes: readonly NodeSpec[]; readonly edits: readonly Edit[] };

/** One timer's work in an app whose edits run from timers: the next edit, or a hit test, which applies what has committed. */
export type TimerWork = readonly ("edit" | "read")[];

export type Launched = Resolved & { readonly timers?: readonly TimerWork[] };

type Model = {
  kind: Primitive;
  key: string | undefined;
  style: Map<string, Json>;
  props: readonly StyleEntry[];
  text: string | undefined;
  handler: boolean | undefined;
  disabled: boolean | undefined;
  children: Model[];
};

type Placed = { readonly path: Path; readonly node: Model };

function modelOf(spec: AppSpec, index: number): Model {
  const node = spec.nodes[index];

  if (node === undefined) throw new Error("edits: no node " + index);

  return {
    kind: node.kind,
    key: node.key,
    style: new Map(node.style.map((entry) => [entry.key, entry.value])),
    props: node.props ?? [],
    text: node.text,
    handler: node.handler,
    disabled: node.disabled,
    children: childrenOf(spec, index).map((child) => modelOf(spec, child)),
  };
}

function fromInit(init: NodeInit): Model {
  return {
    kind: init.kind,
    key: init.key,
    style: new Map(init.style.map((entry) => [entry.key, entry.value])),
    props: init.props ?? [],
    text: init.kind === "Text" ? (init.text ?? "") : undefined,
    handler: undefined,
    disabled: undefined,
    children: [],
  };
}

function placed(root: Model): readonly Placed[] {
  const out: Placed[] = [];

  const visit = (node: Model, path: Path): void => {
    out.push({ path, node });

    for (const [index, child] of node.children.entries()) visit(child, [...path, index]);
  };

  visit(root, []);

  return out;
}

function pick<T>(list: readonly T[], selector: number): T | undefined {
  return list.length === 0 ? undefined : list[selector % list.length];
}

function entriesOf(style: ReadonlyMap<string, Json>): StyleEntry[] {
  return [...style].map(([key, value]) => ({ key, value }));
}

function parentOf(root: Model, path: Path): Model {
  let node = root;

  for (const index of path.slice(0, -1)) node = node.children[index] ?? node;

  return node;
}

function pathOf(root: Model, target: Model): Path {
  return placed(root).find((entry) => entry.node === target)?.path ?? [];
}

function startsWith(path: Path, prefix: Path): boolean {
  return prefix.every((index, at) => path[at] === index);
}

/** The nodes each model has inserted and not yet undone, newest last. */
const INSERTED = new WeakMap<Model, Model[]>();

function insertEdit(root: Model, raw: RawEdit): Edit | undefined {
  const parent = pick(
    placed(root).filter((entry) => !isLeaf(entry.node.kind)),
    raw.a,
  );

  if (parent === undefined) return undefined;
  const at = raw.b % (parent.node.children.length + 1);
  const node = raw.node ?? { kind: "View" as const, style: [] };

  const made = fromInit(node);

  parent.node.children.splice(at, 0, made);
  INSERTED.set(root, [...(INSERTED.get(root) ?? []), made]);

  return { op: "insert", parent: parent.path, at, node };
}

/** How many nodes the edits of a model have removed. */
const REMOVED = new WeakMap<Model, number>();

const removed = (root: Model): void => {
  REMOVED.set(root, (REMOVED.get(root) ?? 0) + 1);
};

/** Removes the newest node an insert made and no edit has removed since: the way back to where the app was. */
function undoEdit(root: Model): Edit | undefined {
  const stack = INSERTED.get(root) ?? [];

  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    const found = placed(root).find((entry) => entry.node === node);

    if (found === undefined || found.path.length === 0) continue;
    parentOf(root, found.path).children.splice(found.path.at(-1) ?? 0, 1);
    removed(root);

    return { op: "remove", path: found.path };
  }

  return undefined;
}

function removeEdit(root: Model, raw: RawEdit): Edit | undefined {
  const target = pick(placed(root).slice(1), raw.a);

  if (target === undefined) return undefined;
  parentOf(root, target.path).children.splice(target.path.at(-1) ?? 0, 1);
  removed(root);

  return { op: "remove", path: target.path };
}

function moveEdit(root: Model, raw: RawEdit): Edit | undefined {
  const target = pick(placed(root).slice(1), raw.a);

  if (target === undefined) return undefined;
  const destinations = placed(root).filter((entry) => !isLeaf(entry.node.kind) && !startsWith(entry.path, target.path));
  const destination = pick(destinations, raw.b);

  if (destination === undefined) return undefined;
  const from = target.path;

  parentOf(root, from).children.splice(from.at(-1) ?? 0, 1);
  const at = raw.c % (destination.node.children.length + 1);

  destination.node.children.splice(at, 0, target.node);

  return { op: "move", from, parent: pathOf(root, destination.node), at };
}

function reorderEdit(root: Model, raw: RawEdit): Edit | undefined {
  const parent = pick(
    placed(root).filter((entry) => entry.node.children.length >= 2),
    raw.a,
  );

  if (parent === undefined) return undefined;
  const count = parent.node.children.length;
  const shift = (raw.b % (count - 1)) + 1;
  const order = Array.from({ length: count }, (_unused, index) => (raw.c % 2 === 1 ? count - 1 - index : (index + shift) % count));
  const children = parent.node.children;

  parent.node.children = order.map((index) => children[index] ?? parent.node);

  return { op: "reorder", parent: parent.path, order };
}

function styleEdit(root: Model, raw: RawEdit): Edit | undefined {
  const target = pick(placed(root), raw.a);

  if (target === undefined) return undefined;
  const style = target.node.style;

  if (raw.entry !== undefined && raw.flag !== false && takes(SCHEMA_TABLES, raw.entry.key, ELEMENT_OF[target.node.kind], false)) {
    style.set(raw.entry.key, raw.entry.value);

    return { op: "style", path: target.path, key: raw.entry.key, value: raw.entry.value, set: true, style: entriesOf(style) };
  }

  const key = pick([...style.keys()], raw.b);

  if (key === undefined) return undefined;
  style.delete(key);

  return { op: "style", path: target.path, key, value: null, set: false, style: entriesOf(style) };
}

function textEdit(root: Model, raw: RawEdit): Edit | undefined {
  const target = pick(
    placed(root).filter((entry) => entry.node.kind === "Text"),
    raw.a,
  );

  if (target === undefined) return undefined;
  target.node.text = raw.text ?? "";

  return { op: "text", path: target.path, text: raw.text ?? "" };
}

function swapKinds(entry: Placed): readonly Primitive[] {
  const leaf = entry.node.children.length === 0;
  const isRoot = entry.path.length === 0;

  if (entry.node.kind === "Text") return ["View", "Pressable"];

  // Nothing swaps into a TextInput: a longer list would change which kind a pinned edit picks. Inserts make new ones.
  if (entry.node.kind === "TextInput") return ["View", "Pressable", "Text"];

  const other: Primitive = entry.node.kind === "View" ? "Pressable" : "View";

  return leaf && !isRoot ? [other, "Text"] : [other];
}

function swapEdit(root: Model, raw: RawEdit): Edit | undefined {
  const target = pick(placed(root), raw.a);
  const kind = target === undefined ? undefined : pick(swapKinds(target), raw.b);

  if (target === undefined || kind === undefined) return undefined;
  const text = kind === "Text" ? (raw.text ?? "x") : undefined;

  target.node.kind = kind;
  target.node.text = text;
  target.node.handler = undefined;
  target.node.disabled = undefined;

  const swapped: Edit = text === undefined ? { op: "swap", path: target.path, kind } : { op: "swap", path: target.path, kind, text };
  const style = entriesOf(target.node.style).filter((entry) => takes(SCHEMA_TABLES, entry.key, ELEMENT_OF[kind], false));
  const props = target.node.props.filter((entry) => takesProp(SCHEMA_TABLES, entry.key, ELEMENT_OF[kind]));

  if (style.length === target.node.style.size && props.length === target.node.props.length) return swapped;
  target.node.style = new Map(style.map((entry) => [entry.key, entry.value]));
  target.node.props = props;

  return { ...swapped, style, props };
}

function pressEdit(root: Model, raw: RawEdit): Edit | undefined {
  const target = pick(
    placed(root).filter((entry) => entry.node.kind === "Pressable"),
    raw.a,
  );

  if (target === undefined) return undefined;
  const handler = raw.b % 2 === 0;
  const disabled = raw.c % 2 === 0;

  target.node.handler = handler;
  target.node.disabled = disabled;

  return { op: "press", path: target.path, handler, disabled };
}

/** With nothing removed yet, a removal comes first: left to the draws alone, few apps removed a node before they tried it again. */
function removedThenRefused(root: Model, raw: RawEdit): readonly Edit[] | undefined {
  const removal = removeEdit(root, raw);
  const again = removal === undefined ? undefined : refusedEdit(root, raw);

  return removal === undefined || again === undefined ? undefined : [removal, ...[again].flat()];
}

/** Changes nothing in the model: the tree after a refused edit is the tree before it. */
function refusedEdit(root: Model, raw: RawEdit): Edit | readonly Edit[] | undefined {
  const all = placed(root);

  const parent = pick(
    all.filter((entry) => !isLeaf(entry.node.kind)),
    raw.a,
  );

  const kind = pick(REFUSALS, raw.c);

  if (parent === undefined || kind === undefined) return undefined;

  if (kind === "cycle") return { op: "refused", kind, parent: parent.path, node: parent.path.slice(0, raw.b % (parent.path.length + 1)) };

  if (kind === "dead") {
    const count = REMOVED.get(root) ?? 0;

    return count === 0 ? removedThenRefused(root, raw) : { op: "refused", kind, parent: parent.path, dead: raw.b % count };
  }

  const node = pick(
    all.filter((entry) => !startsWith(parent.path, entry.path)),
    raw.b,
  );

  const anchor = pick(
    all.filter((entry) => entry.node !== node?.node && (entry.path.length === 0 || entry.path.slice(0, -1).join(",") !== parent.path.join(","))),
    Math.floor(raw.c / REFUSALS.length),
  );

  return node === undefined || anchor === undefined ? undefined : { op: "refused", kind, parent: parent.path, node: node.path, anchor: anchor.path };
}

const RESOLVERS: Readonly<Record<EditOp, (root: Model, raw: RawEdit) => Edit | readonly Edit[] | undefined>> = {
  undo: undoEdit,
  insert: insertEdit,
  remove: removeEdit,
  move: moveEdit,
  reorder: reorderEdit,
  style: styleEdit,
  text: textEdit,
  swap: swapEdit,
  press: pressEdit,
  refused: refusedEdit,
};

function flatten(root: Model): NodeSpec[] {
  const nodes: NodeSpec[] = [];

  const visit = (node: Model, parent: number): void => {
    const at = nodes.length;
    const base: NodeSpec = { parent, kind: node.kind, style: entriesOf(node.style) };
    const shown: NodeSpec = node.props.length === 0 ? base : { ...base, props: node.props };
    const keyed: NodeSpec = node.key === undefined ? shown : { ...shown, key: node.key };
    const texted: NodeSpec = node.text === undefined ? keyed : { ...keyed, text: node.text };
    const handled: NodeSpec = node.handler === undefined ? texted : { ...texted, handler: node.handler };

    nodes.push(node.disabled === undefined ? handled : { ...handled, disabled: node.disabled });

    for (const child of node.children) visit(child, at);
  };

  visit(root, -1);

  return nodes;
}

/** What an app with edits is once they are resolved against its tree: the concrete edits, the spec the tree ends as, and the tree after each edit (the mounted one first). */
export type Resolution = { readonly resolved: Resolved; readonly final: AppSpec; readonly states: readonly (readonly NodeSpec[])[] };

export function resolveSpec(spec: AppSpec): Resolution {
  const root = modelOf(spec, 0);
  const edits: Edit[] = [];
  const states: (readonly NodeSpec[])[] = [spec.nodes];

  for (const raw of spec.edits ?? []) {
    const edit = RESOLVERS[raw.op](root, raw);

    if (edit === undefined) continue;

    // A refusal changes nothing, so both states of a removal and a refusal are the tree after the removal.
    for (const each of [edit].flat()) {
      edits.push(each);
      states.push(flatten(root));
    }
  }

  return { resolved: { nodes: spec.nodes, edits }, final: { nodes: flatten(root) }, states };
}

/** The spec as mounted, with no edit. */
export function mounted(spec: AppSpec): AppSpec {
  return { nodes: spec.nodes };
}

/** The final tree as a spec with no edits: what a fresh run of the same app is. */
export function finalSpec(spec: AppSpec): AppSpec {
  return resolveSpec(spec).final;
}

/** The style an app writes for the entries (the shorthands expanded to props, as @scx/solid does), as a list of props. */
export function propStyle(style: readonly StyleEntry[]): readonly StyleEntry[] {
  const written = expandStyle(Object.fromEntries(style.map((entry) => [entry.key, entry.value])));

  return written.flatMap((key, at) => (at % 2 === 0 ? [{ key: String(key), value: written[at + 1] }] : []));
}

type CppNode = { readonly parent: number; readonly kind: Primitive; readonly key?: string; readonly text?: string; readonly props: readonly { readonly prop: string; readonly bits: number }[] };

export type CppSpec = { readonly nodes: readonly CppNode[]; readonly edits: readonly { readonly nodes: readonly CppNode[] }[] };

function cppNode(node: NodeSpec): CppNode {
  // SAFETY: the entry went through expandStyle, which checks it against the schema; bitsOf takes the checked value.
  const props = [...propStyle(node.style), ...(node.props ?? [])].map((entry) => ({ prop: entry.key, bits: bitsOf(propInfo(entry.key), entry.value as Parameters<typeof bitsOf>[1]) }));
  const base = { parent: node.parent, kind: node.kind, props };
  const keyed = node.key === undefined ? base : { ...base, key: node.key };

  // A lone surrogate is U+FFFD where the engine takes the text (packages/solid/src/utf8.ts), and JSON the C++ reader takes has none.
  return node.text === undefined ? keyed : { ...keyed, text: node.text.toWellFormed() };
}

/** What scx-gen reads (engine/scx-gen/gen_spec.h): the tree as mounted and the tree after each edit, each with its props as schema words. */
export function cppSpec(spec: AppSpec): CppSpec {
  const [mountedNodes = [], ...after] = resolveSpec(spec).states;

  return { nodes: mountedNodes.map(cppNode), edits: after.map((nodes) => ({ nodes: nodes.map(cppNode) })) };
}

const refusalLabels = (edits: readonly Edit[]): readonly string[] => [...new Set(edits.flatMap((edit) => (edit.op === "refused" ? ["edit:refused-" + edit.kind] : [])))];

/** The labels the resolved edits show (collect() in the rules). */
export function editLabels(spec: AppSpec): readonly string[] {
  const { resolved } = resolveSpec(spec);
  const labels = new Set<string>(resolved.edits.map((edit) => "edit:" + edit.op));
  const keys = new Set(spec.nodes.flatMap((node) => (node.key === undefined ? [] : [node.key])));

  for (const [index, edit] of resolved.edits.entries()) {
    if (edit.op === "reorder" || edit.op === "move") labels.add("edit:keyed-move");

    if (edit.op === "move" && edit.from.slice(0, -1).join(",") !== edit.parent.join(",")) labels.add("edit:reparent");

    if (edit.op === "insert" && resolved.edits.slice(0, index).some((before) => before.op === "remove" || before.op === "move")) labels.add("edit:slot-reuse");
  }

  if (keys.size === 0) labels.delete("edit:keyed-move");

  return [...labels, ...refusalLabels(resolved.edits)];
}
