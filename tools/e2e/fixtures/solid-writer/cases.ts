import { ElementType, HEADER_WORDS, OPS, Opcode, PROPS, Prop } from "../../../../schema/generated/schema.ts";
import { installedHost } from "../../../../packages/solid/src/host.ts";
import { OpWriter, ROOT_ID, f32Bits, idGeneration, idIndex } from "../../../../packages/solid/src/op-writer.ts";
import { propInfo, writeProp } from "../../../../packages/solid/src/props.ts";
import {
  createElement,
  createSentinel,
  createTextNode,
  insertNode,
  removeNode,
  render,
  setProp,
} from "../../../../packages/solid/src/renderer.ts";

import type { Host } from "../../../../packages/solid/src/host.ts";
import type { SceneNode } from "../../../../packages/solid/src/shadow-tree.ts";
import type { Style } from "../../../../packages/solid/src/style.ts";

/**
 * Cases for tools/e2e/solid-writer.test.ts: each global function runs one failure of the TS op
 * writer or the shadow tree inside the real engine (scx-js-run) and returns a JSON string. The
 * failure each one covers is named in packages/solid/src/op-writer.ts and shadow-tree.ts.
 */

type Scratch = { firstId?: number; removed?: SceneNode; app?: SceneNode; writer?: OpWriter };

const state: Scratch = {};

function host(): Host {
  const installed = installedHost();

  if (installed === undefined) throw new Error("no host");

  return installed;
}

function attempt(action: () => void): string {
  try {
    action();

    return "";
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

function word(index: number): number {
  return new Uint32Array(host().buffers().ops)[index] ?? 0;
}

/** Writes a COMMIT with this frame number straight into the buffer, bypassing the writer. */
function rawCommit(seq: number): void {
  const words = new Uint32Array(host().buffers().ops);
  const cursor = words[2] ?? HEADER_WORDS;

  words[cursor] = (2 << 8) | Opcode.commit;
  words[cursor + 1] = seq;
  words[2] = cursor + 2;
}

function mountApp(): SceneNode {
  let mounted: SceneNode | undefined;

  render(() => {
    mounted = createElement("view");

    return mounted;
  });

  if (mounted === undefined) throw new Error("render did not run the app");
  state.app = mounted;

  return mounted;
}

const propName = (id: number): string => PROPS.find((info) => info.id === id)?.name ?? `prop ${id}`;

/** One prop and its word as the engine gets them: a float for an f32 prop, else the raw word in hex. */
function entryText(id: number, bits: number): string {
  const isFloat = PROPS.find((info) => info.id === id)?.kind === "f32";
  const value = isFloat ? new Float32Array(new Uint32Array([bits]).buffer)[0] : `0x${bits.toString(16)}`;

  return `${propName(id)}=${value}`;
}

/** One op about a node's props as text, without the node id: "setF32 width=5", "unset width", "setStyleBlock width=5 height=6". */
function opText(op: readonly number[]): string {
  const [head = 0, , first = 0, ...rest] = op;
  const name = OPS.find((info) => info.opcode === (head & 0xff))?.name ?? "unknown op";

  if (name === "unset") return `unset ${propName(first)}`;

  if (name === "setStr") return `setStr ${propName(first)}`;

  if (name !== "setStyleBlock") return `${name} ${entryText(first, rest[0] ?? 0)}`;

  return [name, ...Array.from({ length: first }, (_unused, index) => entryText(rest[index * 2] ?? 0, rest[index * 2 + 1] ?? 0))].join(" ");
}

/** What `action` wrote into the op buffer, op by op, and what it threw. */
function opsOf(action: () => void): string[] {
  const start = word(2);
  const thrown = attempt(action);
  const words = [...new Uint32Array(host().buffers().ops).slice(start, word(2))];
  const ops: string[] = [];

  for (let at = 0; at < words.length; at += (words[at] ?? 0) >>> 8 || words.length) {
    ops.push(opText(words.slice(at, at + ((words[at] ?? 0) >>> 8))));
  }

  return thrown === "" ? ops : [...ops, `threw ${thrown}`];
}

/** A view with no style in a new app. */
function mountView(): SceneNode {
  const app = mountApp();
  const node = createElement("view");

  insertNode(app, node);

  return node;
}

/** Gives a new view each style in turn and returns the ops of each. */
function opsOfStyles(styles: readonly (Style | undefined)[]): string[][] {
  const node = mountView();

  return styles.map((style) => opsOf(() => setProp(node, "style", style)));
}

const cases = {
  // [word-count] fixed ops, text ops and a variable-length style block, one after the other.
  wordCount() {
    const writer = new OpWriter(host());
    const view = writer.allocateId();
    const text = writer.allocateId();
    const label = writer.allocateId();

    writer.create(view, ElementType.view);
    writer.setStyleBlock(view, [
      [Prop.width, f32Bits(120)],
      [Prop.height, f32Bits(40)],
      [Prop.fill, 0xff0000ff],
    ]);
    writer.create(text, ElementType.text);
    writer.createText(label, "counted");
    writer.insert(ROOT_ID, view);
    writer.insert(view, text);
    writer.insert(text, label);
    writer.setStr(view, Prop.key, "counted-view");
    const seq = writer.commit();

    return JSON.stringify({ ok: writer.ok, seq });
  },

  // [float-bits] numbers become IEEE-754 single bits.
  floatBits() {
    const writer = new OpWriter(host());
    const view = writer.allocateId();

    writer.create(view, ElementType.view);
    writer.setF32(view, Prop.width, 12.5);
    writer.setF32(view, Prop.height, 100.25);
    writer.insert(ROOT_ID, view);
    writer.commit();

    return JSON.stringify({ one: f32Bits(1), minusTwo: f32Bits(-2), half: f32Bits(0.5), ok: writer.ok });
  },

  // [utf8-strings] two-, three- and four-byte characters, and a lone surrogate.
  utf8Strings() {
    const writer = new OpWriter(host());
    const view = writer.allocateId();

    const texts = [
      "héllo wörld",
      "日本語",
      "😀 emoji",
      "lone \ud800 surrogate",
      "",
      "\u007f\u0080\u07ff\u0800\uffff",
      "\u{10000}\u{10ffff}",
      "\udc00 low first \ud800\ud800\udc00 high last \ud800",
      "nul\u0000kept",
      "after",
    ];

    const ids = texts.map(() => writer.allocateId());

    writer.create(view, ElementType.text);
    writer.insert(ROOT_ID, view);
    texts.forEach((text, index) => {
      writer.createText(ids[index] ?? 0, text);
      writer.insert(view, ids[index] ?? 0);
    });
    writer.commit();

    return JSON.stringify({ ok: writer.ok });
  },

  // [chunk-flush] more ops than the buffer holds: the writer flushes chunks, and counts them here.
  chunkFlush() {
    const real = host();
    let flushes = 0;

    const counting: Host = {
      buffers: () => real.buffers(),
      flushChunk: () => {
        flushes += 1;

        return real.flushChunk();
      },
      discardChunks: () => real.discardChunks(),
      requestFrame: () => real.requestFrame(),
      measure: (id) => real.measure(id),
      hitTest: (x, y) => real.hitTest(x, y),
      onDispatch: (callback) => real.onDispatch(callback),
      serviceCall: (id, service, method, args) => real.serviceCall(id, service, method, args),
      serviceCancel: (id) => real.serviceCancel(id),
      onAnswers: (callback) => real.onAnswers(callback),
    };

    const writer = new OpWriter(counting);
    const count = 100_000;

    for (let index = 0; index < count; index += 1) writer.create(writer.allocateId(), ElementType.view);
    writer.commit();

    return JSON.stringify({ ok: writer.ok, flushes, count });
  },

  // [stale-views] the engine replaces the buffers between two writes.
  staleStart() {
    const writer = new OpWriter(host());

    state.writer = writer;
    writer.create(writer.allocateId(), ElementType.view);

    return JSON.stringify({ ok: writer.ok, cursor: word(2) });
  },
  staleFinish() {
    const writer = state.writer;

    if (writer === undefined) throw new Error("staleStart did not run");
    const before = new Uint32Array(host().buffers().ops).byteLength;
    const id = writer.allocateId();

    writer.create(id, ElementType.view);
    writer.insert(ROOT_ID, id);
    writer.commit();

    return JSON.stringify({ ok: writer.ok, bufferBytes: before, cursor: word(2) });
  },

  // [rejected-batch] an insert of an id that was never created.
  rejectedBatch() {
    const writer = new OpWriter(host());

    writer.insert(ROOT_ID, makeMissingId());
    writer.commit();

    return JSON.stringify({ ok: writer.ok });
  },

  // [id-reuse] a released slot comes back with generation + 1, and the old id is stale.
  idReuseCreate() {
    const writer = new OpWriter(host());
    const id = writer.allocateId();

    state.writer = writer;
    state.firstId = id;
    writer.create(id, ElementType.view);
    writer.insert(ROOT_ID, id);
    writer.commit();

    return JSON.stringify({ id, index: idIndex(id), generation: idGeneration(id) });
  },
  idReuseDestroy() {
    const writer = state.writer;
    const id = state.firstId;

    if (writer === undefined || id === undefined) throw new Error("idReuseCreate did not run");
    writer.destroy(id);
    writer.releaseId(id);
    writer.commit();

    return "destroyed";
  },
  idReuseAgain() {
    const writer = state.writer;

    if (writer === undefined) throw new Error("idReuseCreate did not run");
    const reused = writer.allocateId();

    writer.create(reused, ElementType.view);
    writer.insert(ROOT_ID, reused);
    writer.commit();

    return JSON.stringify({ reused, index: idIndex(reused), generation: idGeneration(reused) });
  },
  idStale() {
    const writer = state.writer;
    const stale = state.firstId;

    if (writer === undefined || stale === undefined) throw new Error("idReuseCreate did not run");
    writer.setF32(stale, Prop.width, 5);
    writer.commit();

    return JSON.stringify({ stale });
  },
  outOfIds() {
    const writer = new OpWriter(host());
    let last = -1;
    let count = 0;

    for (; count < 20_000_000; count += 1) {
      last = writer.allocateId();

      if (last === 0) break;
    }

    return JSON.stringify({ count, last, error: writer.error, ok: writer.ok });
  },

  // [frame-seq] two batches in order, then a replayed number.
  frameBatch() {
    const writer = new OpWriter(host());
    const id = writer.allocateId();

    writer.create(id, ElementType.view);
    writer.insert(ROOT_ID, id);

    return JSON.stringify({ seq: writer.commit() });
  },
  frameSecond() {
    const writer = new OpWriter(host());

    return JSON.stringify({ seq: writer.commit(), headerFrame: word(4) });
  },
  frameReplay() {
    rawCommit(1);

    return "replayed";
  },

  // [overflow] a string larger than the whole arena, then a good batch after discardBatch.
  overflow() {
    const writer = new OpWriter(host());
    const id = writer.allocateId();

    writer.create(id, ElementType.text);
    writer.insert(ROOT_ID, id);
    writer.createText(writer.allocateId(), "x".repeat(300_000));
    const failed = writer.error;
    const seq = writer.commit();

    writer.discardBatch();
    const again = writer.allocateId();

    writer.create(again, ElementType.view);
    writer.insert(ROOT_ID, again);
    const recovered = writer.commit();

    return JSON.stringify({ failed, seq, recovered, ok: writer.ok });
  },

  // [prop-kind] the wrong op for a color prop, then the right one through props.ts.
  propKindWrong() {
    const writer = new OpWriter(host());
    const id = writer.allocateId();

    writer.create(id, ElementType.view);
    writer.insert(ROOT_ID, id);
    writer.setF32(id, Prop.fill, 1);
    writer.commit();

    return "wrong";
  },
  propKindRight() {
    const writer = new OpWriter(host());
    const id = writer.allocateId();

    writer.create(id, ElementType.view);
    writer.insert(ROOT_ID, id);
    writeProp(writer, id, propInfo("fill"), "#336699");
    writer.commit();
    const unknown = attempt(() => propInfo("nonsense"));
    const badColor = attempt(() => writeProp(writer, id, propInfo("fill"), "blue"));

    return JSON.stringify({ unknown, badColor });
  },

  // [cycle]
  cycle() {
    const app = mountApp();
    const parent = createElement("view");
    const child = createElement("view");

    insertNode(app, parent);
    insertNode(parent, child);
    const message = attempt(() => insertNode(child, parent));
    const self = attempt(() => insertNode(parent, parent));

    return JSON.stringify({ message, self });
  },

  // [anchor]
  anchor() {
    const app = mountApp();
    const other = createElement("view");
    const stranger = createElement("view");
    const child = createElement("view");

    insertNode(app, other);
    const message = attempt(() => insertNode(app, child, stranger));

    return JSON.stringify({ message });
  },

  // [dead-node] remove a node, let the batch commit (it is destroyed there), then insert it again.
  deadStart() {
    const app = mountApp();
    const doomed = createElement("view");

    state.removed = doomed;
    insertNode(app, doomed);
    removeNode(app, doomed);

    return "removed";
  },
  deadReinsert() {
    const app = state.app;
    const doomed = state.removed;

    if (app === undefined || doomed === undefined) throw new Error("deadStart did not run");

    return JSON.stringify({ message: attempt(() => insertNode(app, doomed)), alive: doomed.alive });
  },

  // [virtual-marker] a marker among real nodes never reaches the engine.
  virtualMarker() {
    const app = mountApp();
    const first = createElement("view");
    const marker = createSentinel();
    const last = createElement("view");

    insertNode(app, first);
    insertNode(app, marker);
    insertNode(app, last);
    const label = createTextNode("kept");
    const text = createElement("text");

    insertNode(text, label);
    insertNode(app, text, marker);

    return JSON.stringify({ markerId: marker.id });
  },

  // [same-style] the same object, unchanged and changed in place, then a new object.
  sameStyle() {
    const style: Style = { width: 10, height: 20 };
    const node = mountView();
    const first = opsOf(() => setProp(node, "style", style));
    const again = opsOf(() => setProp(node, "style", style));

    style.width = 30;
    const mutated = opsOf(() => setProp(node, "style", style));
    const equalToMutated = opsOf(() => setProp(node, "style", { width: 30, height: 20 }));
    const equalToWritten = opsOf(() => setProp(node, "style", { width: 30, height: 20 }));

    return JSON.stringify({ first, again, mutated, equalToMutated, equalToWritten });
  },

  // [style-regains]
  styleRegains() {
    return JSON.stringify(
      opsOfStyles([
        { width: 10, height: 20, fill: "#112233", radius: 3 },
        { height: 20 },
        { width: 10, height: 20, fill: "#112233", radius: 3 },
        { width: undefined, height: 20, radius: 3 },
        undefined,
        undefined,
        { width: 10 },
        {},
        { width: 10, height: 20 },
      ]),
    );
  },

  // [style-reorder]
  styleReorder() {
    return JSON.stringify(
      opsOfStyles([
        { width: 10, gap: 4, radius: 3 },
        { radius: 3, width: 10, gap: 4 },
        { gap: 5, radius: 6, width: 10 },
        { opacity: 0.5, gap: 5, radius: 7, width: 10 },
        { width: 11, opacity: 0.25, gap: 5, radius: 7 },
      ]),
    );
  },

  // [group-swap]
  groupSwap() {
    return JSON.stringify(
      opsOfStyles([
        { width: 50, gap: 1, wFull: true },
        { wFull: true, gap: 1, width: 50 },
        { width: 50, gap: 1, wFull: false },
        { size: [50, 60], gap: 1 },
        { size: [50, 60], wFull: true, heightPercent: 25 },
        { widthPercent: 100, heightPercent: 25, height: 60 },
        { height: 60, size: [70, 80], width: 90 },
      ]),
    );
  },

  // [throw-then-good] a value of the wrong range, a wrong shorthand argument and an unknown name, each after a change and a loss.
  throwThenGood() {
    // SAFETY: a name the types refuse, as untyped code would write it: the renderer must refuse it too.
    const unknown = { radius: 9, sise: 3 } as Style;

    return JSON.stringify(
      opsOfStyles([
        { width: 10, height: 20, radius: 3 },
        { radius: 9, width: -1, opacity: 0.5 },
        { radius: 9, size: [5, Number.NaN] },
        unknown,
        { radius: 9, width: Number.NaN, wFull: true },
        { width: 10, height: 20, radius: 3 },
      ]),
    );
  },
  throwAtFirst() {
    return JSON.stringify(opsOfStyles([{ width: 10, opacity: 2 }, { width: 10, opacity: 1 }]));
  },

  // [prop-again] direct props, with a second one beside them.
  propAgain() {
    const node = mountView();
    const values = [undefined, 10, 10, undefined, undefined, 10, 12];

    const ops = [
      opsOf(() => setProp(node, "height", 20)),
      ...values.map((value) => opsOf(() => setProp(node, "width", value))),
      opsOf(() => setProp(node, "width", -1)),
      opsOf(() => setProp(node, "width", 12)),
      opsOf(() => setProp(node, "height", 20)),
      opsOf(() => setProp(node, "key", "a")),
      opsOf(() => setProp(node, "key", "a")),
    ];

    return JSON.stringify(ops);
  },

  // [no-style] nodes that never get a style or a prop, before and after others that do.
  noStyle() {
    const app = mountApp();
    const nodes = Array.from({ length: 4 }, () => createElement("view"));

    for (const node of nodes) insertNode(app, node);
    const [styled, plain, emptied, late] = nodes;

    if (styled === undefined || plain === undefined || emptied === undefined || late === undefined) throw new Error("no nodes");

    return JSON.stringify([
      opsOf(() => setProp(styled, "style", { width: 10 })),
      opsOf(() => setProp(styled, "height", 20)),
      opsOf(() => setProp(emptied, "style", {})),
      opsOf(() => setProp(emptied, "style", undefined)),
      opsOf(() => setProp(plain, "height", undefined)),
      opsOf(() => setProp(late, "style", { width: 10 })),
      opsOf(() => setProp(late, "height", 20)),
    ]);
  },
} satisfies Record<string, () => string>;

function makeMissingId(): number {
  return makeIdForIndex(900_000, 0);
}

function makeIdForIndex(index: number, generation: number): number {
  return (((generation & 0xff) << 24) | (index & 0xffffff)) >>> 0;
}

Object.assign(globalThis, cases);
