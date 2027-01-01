import { createRenderer } from "@solidjs/universal";

import { ElementType } from "../../../schema/generated/schema.ts";

import type { Host } from "./host.ts";
import { connectEvents, forgetPress, setPress } from "./events.ts";
import type { PressHandler } from "./events.ts";
import { SCRATCH_BROKEN, installedHost, scratchView } from "./host.ts";
import { OpWriter } from "./op-writer.ts";
import { checkTarget, indexOfName, propInfo, writeProp, writeStyleBlock, writeStyleChanges } from "./props.ts";
import { expandStyle } from "./shorthand.ts";
import type { PropValue } from "./props.ts";
import { SceneNode, firstRealFrom, isDescendantOf, link, makeRoot, subtreeIds, unlink } from "./shadow-tree.ts";
import type { Style } from "./style.ts";

/** What one render() call owns: the writer into the engine's buffers and the shadow tree. */
type Session = {
  readonly host: Host;
  readonly writer: OpWriter;
  readonly root: SceneNode;
  /** Nodes removed since the last commit: destroyed then, unless Solid put them back. */
  readonly removed: SceneNode[];
  commitQueued: boolean;
};

let current: Session | undefined;

function session(): Session {
  if (current === undefined) throw new Error("render() was not called: there is no engine to write to");

  return current;
}

/** Destroys the removed nodes that nobody re-inserted, with their subtrees, and frees their ids. */
function destroyRemoved(target: Session): void {
  for (const node of target.removed.splice(0)) {
    if (node.parent !== undefined || !node.alive) continue;
    const ids = subtreeIds(node);

    target.writer.destroy(node.id);
    forgetPress(ids);

    for (const id of ids) target.writer.releaseId(id);
  }
}

/**
 * Ends the batch: COMMIT, then a request for a frame. Queued as a microtask the first time a write
 * happens, so everything Solid's flush writes in one go lands in one batch, and the host's drain
 * (which runs after the flush) sees it.
 */
function commitNow(target: Session): void {
  target.commitQueued = false;
  destroyRemoved(target);

  // The engine refused an earlier batch (D-61 Q5): JS is ahead of it, and nothing is resynced.
  if (scratchView(target.host.buffers())[SCRATCH_BROKEN] === 1) {
    target.writer.discardBatch();

    return;
  }

  if (target.writer.ok) {
    target.writer.commit();
  } else {
    const failure = target.writer.error;

    target.writer.discardBatch();
    throw new Error(`the op writer failed (${failure}); the batch was dropped`);
  }

  target.host.requestFrame();
}

/**
 * Commits the batch now when writes are waiting for their microtask: a read (measure, hitTest) must
 * see what the app wrote before it.
 */
export function commitPending(): void {
  if (current !== undefined && current.commitQueued) commitNow(current);
}

function touched(): Session {
  const target = session();

  if (!target.commitQueued) {
    target.commitQueued = true;
    queueMicrotask(() => {
      if (target.commitQueued) commitNow(target);
    });
  }

  return target;
}

type ElementKind = "view" | "text" | "text_input";

const ELEMENT_TYPES: ReadonlyMap<string, number> = new Map([
  ["view", ElementType.view],
  ["text", ElementType.text],
  ["text_input", ElementType.textInput],
]);

function isElementKind(tag: string): tag is ElementKind {
  return ELEMENT_TYPES.has(tag);
}

/** The compiler passes an element's all-static props here instead of calling setProp for each. */
function createElement(tag: string, staticProps?: Record<string, PropValue | Style>): SceneNode {
  if (!isElementKind(tag)) throw new TypeError(`<${tag}> is not an scx element; use <view>, <text> or <text_input>`);
  const target = touched();
  const id = target.writer.allocateId();

  target.writer.create(id, ELEMENT_TYPES.get(tag) ?? ElementType.view);
  const node = new SceneNode(tag, id);

  for (const [name, value] of Object.entries(staticProps ?? {})) {
    if (name !== "children" && name !== "ref") setProperty(node, name, value);
  }

  return node;
}

function createTextNode(value: string): SceneNode {
  const target = touched();
  const id = target.writer.allocateId();
  const node = new SceneNode("text-node", id);

  node.content = value;
  target.writer.createText(id, value);

  return node;
}

/** The empty text node Solid keeps as a position marker. Never sent to the engine. */
function createSentinel(): SceneNode {
  return new SceneNode("marker", 0);
}

function isTextNode(node: SceneNode): boolean {
  return node.kind === "text-node" || node.kind === "marker";
}

function replaceText(node: SceneNode, value: string): void {
  if (node.kind !== "text-node") throw new TypeError("replaceText expects a text node");

  if (node.content === value) return;
  node.content = value;
  touched().writer.setText(node.id, value);
}

/** Solid passes a missing anchor as undefined or null. */
function insertNode(parent: SceneNode, node: SceneNode, marker?: SceneNode | null): void {
  const target = touched();
  const anchor = marker ?? undefined;

  if (!node.alive) throw new Error("insertNode: the node was removed and its ids are gone");

  if (parent.kind === "text_input" && node.kind !== "marker") throw new TypeError(`<text_input> takes no children (node ${parent.id}); its content is the value prop`);

  if (isDescendantOf(parent, node)) throw new Error("insertNode: the parent is inside the node");

  if (anchor !== undefined && anchor.parent !== parent) {
    throw new Error("insertNode: the anchor is not a child of the parent");
  }

  unlink(node);
  link(parent, node, anchor);

  if (node.kind === "marker") return;
  const before = firstRealFrom(node.next);

  target.writer.insert(parent.id, node.id, before === undefined ? 0 : before.id);
}

function removeNode(parent: SceneNode, node: SceneNode): void {
  const target = touched();

  if (node.parent !== parent) throw new Error("removeNode: the node is not a child of the parent");
  unlink(node);

  if (node.kind === "marker") return;
  target.writer.remove(parent.id, node.id);
  target.removed.push(node);
}

function setStyle(node: SceneNode, style: Style | undefined): void {
  const target = touched();

  if (node.style === style) return;
  const written = expandStyle(style ?? {});

  if (node.written.length === 0) {
    writeStyleBlock(target.writer, node, written);
  } else {
    writeStyleChanges(target.writer, node, written, node.written);
  }

  node.style = style;
  node.written = written;
}

function setDirectProp(node: SceneNode, name: string, value: PropValue): void {
  const target = touched();
  const info = propInfo(name);
  const at = indexOfName(node.props, name);

  if (value === undefined) {
    if (at < 0) return;
    target.writer.unset(node.id, info.id);
    node.props = node.props.toSpliced(at, 2);

    return;
  }

  if (at >= 0 && node.props[at + 1] === value) return;
  checkTarget(info, node);
  writeProp(target.writer, node.id, info, value);
  node.props = at < 0 ? node.props.concat(name, value) : node.props.with(at + 1, value);
}

function setProperty<T>(node: SceneNode, name: string, value: T): void {
  if (name === "style") {
    // SAFETY: the JSX types (jsx-runtime.ts) give `style` the Style type and nothing else.
    setStyle(node, value as Style | undefined);

    return;
  }

  if (name === "onPress") {
    // SAFETY: the JSX types give `onPress` the PressHandler type; setPress throws for anything else at run time.
    setPress(touched().writer, node, value as PressHandler | undefined);

    return;
  }

  // SAFETY: every other prop is a string or a number by the same JSX types; props.ts rejects the rest.
  setDirectProp(node, name, value as PropValue);
}

/**
 * Ties a paint prop of the node to a live slot: from now on the engine paints slot * scale + offset
 * for it, every frame, with no op and no JS call. Layout props are refused by the engine's decoder
 * (the batch is dropped and reported), because a slot write does not run layout. Use it from a
 * ref: `ref={(node) => bindLive(node, "fillLevel", 3)}`.
 */
export function bindLive(node: SceneNode, prop: string, slot: number, scale = 1, offset = 0): void {
  if (node.kind === "text-node" || node.kind === "marker") throw new TypeError("bindLive expects an element");
  const info = propInfo(prop);

  checkTarget(info, node);
  touched().writer.bindLive(node.id, info.id, slot, scale, offset);
}

const renderer = createRenderer<SceneNode>({
  createElement,
  createTextNode,
  createSentinel,
  isTextNode,
  replaceText,
  insertNode,
  removeNode,
  setProperty,
  getParentNode: (node) => node.parent,
  getFirstChild: (node) => node.firstChild,
  getNextSibling: (node) => node.next,
});

export const {
  render: renderInto,
  insert,
  spread,
  setProp,
  mergeProps,
  effect,
  memo,
  createComponent,
  applyRef,
  ref,
} = renderer;

export { createElement, createSentinel, createTextNode, insertNode, removeNode };

/**
 * Connects to the engine's host and mounts the app under the window root. Returns the dispose
 * function. The first batch is committed before this returns, so the host's first apply has the
 * whole app.
 */
export function render(code: () => SceneNode, host: Host | undefined = installedHost()): () => void {
  if (host === undefined) throw new Error("render() needs the scx host: run inside the engine");

  const created: Session = {
    host,
    writer: new OpWriter(host),
    root: makeRoot(),
    removed: [],
    commitQueued: false,
  };

  current = created;
  connectEvents(host);
  const dispose = renderInto(code, created.root);

  if (created.commitQueued) commitNow(created);

  return dispose;
}
