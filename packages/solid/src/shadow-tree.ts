import { ROOT_ID } from "./op-writer.ts";
import type { Written } from "./shorthand.ts";
import type { Style } from "./style.ts";

/**
 * The JS side's copy of the tree's structure: parent, first child, next sibling and the ids, so
 * Solid's renderer can ask "who is the parent of this node" without crossing the bridge (a bridge
 * call per question would cost more than the frame). It holds structure only. Styles, layout and
 * everything else stay in the engine, and are read through measure().
 *
 * Ways it can drift from the engine's tree, written before the code (D-18). Each has an E2E case in
 * tools/e2e/solid-writer.test.ts.
 *
 *  1. The decoder rejects a batch and drops it while the shadow tree already moved on. The shadow
 *     tree cannot know; the session reports the rejection (reason and detail) once, marks the app
 *     broken and drops what it writes from then on (D-61 Q5): the last good tree stays and nothing is
 *     resynced. [rejected-batch]
 *  2. A node is inserted twice, or into a descendant of itself. The shadow tree refuses before any
 *     op is written, which keeps the engine's cycle check from being the first to notice. [cycle]
 *  3. An anchor is not a child of the parent (Solid's reconciler passes a stale marker). The
 *     shadow tree refuses it; the engine would say not_a_child. [anchor]
 *  4. A removed node is used again. removeNode writes DESTROY and releases the ids of the whole
 *     subtree, so a later insert of it would be a stale id; the shadow tree marks it dead and
 *     refuses. [dead-node]
 *  5. A virtual node (the empty text Solid uses as a marker) is sent to the engine, where a text
 *     node under a view is refused. Virtual nodes have no id, are never written, and an insert
 *     before one resolves to the next real sibling. [virtual-marker]
 */

export type NodeKind = "root" | "view" | "text" | "text-node" | "marker";

export class SceneNode {
  readonly kind: NodeKind;
  /** The engine id; 0 for a marker, which only exists here. */
  readonly id: number;
  parent: SceneNode | undefined;
  firstChild: SceneNode | undefined;
  lastChild: SceneNode | undefined;
  next: SceneNode | undefined;
  previous: SceneNode | undefined;
  alive = true;
  /** The last style given, so an unchanged style is skipped. */
  style: Style = {};
  /** The props that style wrote (shorthands expanded), so a change writes only what changed. */
  written: Written = new Map();
  /** The last value of each direct prop, by name. */
  props = new Map<string, string | number | boolean>();
  content = "";

  constructor(kind: NodeKind, id: number) {
    this.kind = kind;
    this.id = id;
  }
}

export function makeRoot(): SceneNode {
  return new SceneNode("root", ROOT_ID);
}

export function isDescendantOf(node: SceneNode, ancestor: SceneNode): boolean {
  for (let current: SceneNode | undefined = node; current !== undefined; current = current.parent) {
    if (current === ancestor) return true;
  }

  return false;
}

/** Takes `node` out of its parent's list. Does not touch the engine. */
export function unlink(node: SceneNode): void {
  const parent = node.parent;

  if (parent === undefined) return;

  if (node.previous === undefined) {
    parent.firstChild = node.next;
  } else {
    node.previous.next = node.next;
  }

  if (node.next === undefined) {
    parent.lastChild = node.previous;
  } else {
    node.next.previous = node.previous;
  }

  node.parent = undefined;
  node.next = undefined;
  node.previous = undefined;
}

/** Puts `node` into `parent` before `anchor`, or last. The caller checked the anchor. */
export function link(parent: SceneNode, node: SceneNode, anchor: SceneNode | undefined): void {
  node.parent = parent;

  if (anchor === undefined) {
    node.previous = parent.lastChild;

    if (parent.lastChild === undefined) {
      parent.firstChild = node;
    } else {
      parent.lastChild.next = node;
    }

    parent.lastChild = node;

    return;
  }

  node.next = anchor;
  node.previous = anchor.previous;

  if (anchor.previous === undefined) {
    parent.firstChild = node;
  } else {
    anchor.previous.next = node;
  }

  anchor.previous = node;
}

/** The first node at or after `from` that the engine knows: markers have no id. */
export function firstRealFrom(from: SceneNode | undefined): SceneNode | undefined {
  for (let current = from; current !== undefined; current = current.next) {
    if (current.kind !== "marker") return current;
  }

  return undefined;
}

/** Every node in the subtree, children before parents. */
export function subtreeIds(node: SceneNode): number[] {
  const ids: number[] = [];

  for (let child = node.firstChild; child !== undefined; child = child.next) {
    ids.push(...subtreeIds(child));
  }

  if (node.kind !== "marker") ids.push(node.id);
  node.alive = false;

  return ids;
}
