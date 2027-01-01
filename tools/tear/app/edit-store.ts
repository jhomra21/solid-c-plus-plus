import { createSignal, insertNode } from "@scx/solid";

import type { SceneNode, Style } from "@scx/solid";

import type { Edit, Path } from "../gen/edits.ts";
import type { NodeSpec, Primitive, StyleEntry } from "../gen/spec.ts";

/**
 * The state of a generated app (tools/tear, T2): one signal for each thing an edit can change, and the edits as writes to them. It
 * has no tree logic: gen-app.tsx reads the signals and the engine, not this file, makes the tree. An edit moves an item between
 * two lists or writes one cell, so a keyed move, a reparent and a slot reuse are what the reconciler is asked to do.
 */

export type Cell<T> = readonly [() => T, (value: T) => void];

export type Item = {
  readonly key: string | undefined;
  readonly kind: Cell<Primitive>;
  readonly style: Cell<Style>;
  /** Read once, where a node is made. */
  props: readonly StyleEntry[];
  readonly text: Cell<string>;
  readonly handler: Cell<boolean>;
  readonly disabled: Cell<boolean>;
  readonly kids: Cell<readonly Item[]>;
  /** The node its primitive made last, from the ref. */
  node?: SceneNode;
};

type Init = Pick<NodeSpec, "kind" | "key" | "style" | "props" | "text" | "handler" | "disabled">;

// SAFETY: a style entry is a prop or shorthand name with the value an app would write; props.ts checks it where it is set.
const styleOf = (entries: readonly StyleEntry[]) => Object.fromEntries(entries.map((entry) => [entry.key, entry.value])) as Style;

// SAFETY: createSignal(value) is a getter and a setter of the value's type; the cell type names the two.
const cell = createSignal as <T>(value: T) => Cell<T>;

export function must<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error("gen-app: " + what + " is not there");

  return value;
}

export function item(init: Init, kids: readonly Item[]): Item {
  const [read, write] = cell(kids);
  let current = kids;

  // The list is read back as written, before the flush: an edit that moves a node reads the parent it just changed.
  const list: Cell<readonly Item[]> = [
    () => {
      read();

      return current;
    },
    (value) => {
      current = value;
      write(value);
    },
  ];

  return { key: init.key, kind: cell(init.kind), style: cell(styleOf(init.style)), props: init.props ?? [], text: cell(init.text ?? ""), handler: cell(init.handler ?? true), disabled: cell(init.disabled ?? false), kids: list };
}

const at = (root: Item, path: Path): Item => path.reduce((found, index) => must(found.kids[0]()[index], "child " + String(index)), root);
const without = (list: readonly Item[], index: number): readonly Item[] => list.filter((_unused, at) => at !== index);
const put = (list: readonly Item[], index: number, value: Item): readonly Item[] => [...list.slice(0, index), value, ...list.slice(index)];

type Of<Op extends Edit["op"]> = Extract<Edit, { readonly op: Op }>;

function place(root: Item, parent: Path, index: number, value: Item): void {
  const holder = at(root, parent);

  holder.kids[1](put(holder.kids[0](), index, value));
}

function take(root: Item, path: Path): Item {
  const holder = at(root, path.slice(0, -1));
  const index = path.at(-1) ?? 0;
  const taken = must(holder.kids[0]()[index], "child " + String(index));

  holder.kids[1](without(holder.kids[0](), index));

  return taken;
}

/** The items taken out of the tree for good, oldest first; their nodes are destroyed by the commit that follows. */
const dead: Item[] = [];

const nodeOf = (found: Item): SceneNode => must(found.node, "a node");

/** A refused insert has to throw at the call, so an app that gets past it says so. */
function refused(root: Item, edit: Of<"refused">): void {
  const parent = nodeOf(at(root, edit.parent));
  const node = nodeOf(edit.kind === "dead" ? must(dead[edit.dead], "a removed node") : at(root, edit.node));
  const anchor = edit.kind === "anchor" ? nodeOf(at(root, edit.anchor)) : undefined;

  try {
    insertNode(parent, node, anchor);
  } catch {
    return;
  }

  throw new Error("gen-app: the " + edit.kind + " insert the package has to refuse was accepted");
}

function reorder(root: Item, edit: Of<"reorder">): void {
  const holder = at(root, edit.parent);
  const before = holder.kids[0]();

  holder.kids[1](edit.order.map((index) => must(before[index], "child " + String(index))));
}

function swap(root: Item, edit: Of<"swap">): void {
  const found = at(root, edit.path);

  if (edit.style !== undefined) found.style[1](styleOf(edit.style));
  found.props = edit.props ?? found.props;
  found.kind[1](edit.kind);
  at(root, edit.path).text[1](edit.text ?? "");
}

function press(root: Item, edit: Of<"press">): void {
  at(root, edit.path).handler[1](edit.handler);
  at(root, edit.path).disabled[1](edit.disabled);
}

export function apply(root: Item, edit: Edit): void {
  switch (edit.op) {
    case "insert":
      place(root, edit.parent, edit.at, item(edit.node, []));
      break;
    case "remove":
      dead.push(take(root, edit.path));
      break;
    case "move":
      place(root, edit.parent, edit.at, take(root, edit.from));
      break;
    case "reorder":
      reorder(root, edit);
      break;
    case "style":
      at(root, edit.path).style[1](styleOf(edit.style));
      break;
    case "text":
      at(root, edit.path).text[1](edit.times === undefined ? edit.text : edit.text.repeat(edit.times));
      break;
    case "swap":
      swap(root, edit);
      break;
    case "press":
      press(root, edit);
      break;
    case "refused":
      refused(root, edit);
      break;
  }
}
