import { createSignal, flush, hitTest, installedHost, measure, render } from "@scx/solid";
import type { SceneNode } from "@scx/solid";

/**
 * [read-after-write], [reads-pending] and [reads-signature]: three nodes whose handlers run the reads. A read
 * must see the write made just before it (the bridge applies and lays out first),.
 */

const LOOPS = 100_000;
const PROBES = 20_000;

const [width, setWidth] = createSignal(50);
let box: SceneNode | undefined;

function host() {
  const found = installedHost();

  if (found === undefined) throw new Error("no host");

  return found;
}

function boxNode(): SceneNode {
  if (box === undefined) throw new Error("the box was not made");

  return box;
}

/** A write, then reads of it, in the same handler. */
function readAfterWrite(): void {
  const before = { rect: measure(boxNode())?.width, hit: hitTest(100, 10) === boxNode().id };

  setWidth(120);
  flush();
  const after = { rect: measure(boxNode())?.width, hit: hitTest(100, 10) === boxNode().id };

  console.log(JSON.stringify({ before, after }));
}

/** Writes and reads interleaved LOOPS times; every answer is checked against the width just written. */
function loop(): void {
  let wrong = 0;

  for (let index = 0; index < LOOPS; index += 1) {
    const wanted = 10 + (index % 90);

    setWidth(wanted);
    flush();

    if (measure(boxNode())?.width !== wanted) wrong += 1;

    if (hitTest(wanted - 1, 5) !== boxNode().id) wrong += 1;

    if (hitTest(wanted + 1, 5) === boxNode().id) wrong += 1;
  }

  console.log(JSON.stringify({ calls: LOOPS * 3, wrong }));
}

function outcome(call: () => number | boolean): string {
  try {
    return String(call());
  } catch (failure) {
    return failure instanceof TypeError ? "TypeError" : "other";
  }
}

/** The host's reads as an app that ignores the types could call them. */
type LooseReads = {
  measure(id?: string | readonly number[] | number): number;
  hitTest(x?: string | number, y?: string | number): number;
};

/** Arguments a read does not take, and numbers that name nothing. */
function signatures(): void {
  // SAFETY: the same functions as Host's, typed for arguments the types would refuse: that is what is tested.
  const readers = host() as LooseReads;
  const id = boxNode().id;

  const probes = {
    "measure:valid": () => readers.measure(id),
    "measure:string": () => readers.measure("a"),
    "measure:object": () => readers.measure([]),
    "measure:undefined": () => readers.measure(),
    "measure:fraction": () => readers.measure(1.5),
    "measure:negative": () => readers.measure(-1),
    "measure:nan": () => readers.measure(Number.NaN),
    "measure:huge": () => readers.measure(2 ** 40),
    "measure:zero": () => readers.measure(0),
    "hit:inside": () => readers.hitTest(5, 5) === id,
    "hit:string": () => readers.hitTest("a", 1),
    "hit:second-string": () => readers.hitTest(1, "b"),
    "hit:one-argument": () => readers.hitTest(1),
    "hit:nan": () => readers.hitTest(Number.NaN, 5),
    "hit:infinity": () => readers.hitTest(Number.POSITIVE_INFINITY, 5),
    "hit:negative": () => readers.hitTest(-5, -5),
  } satisfies Record<string, () => number | boolean>;

  const results: Record<string, string> = {};

  for (const [name, call] of Object.entries(probes)) {
    let last = "";

    for (let index = 0; index < PROBES; index += 1) last = outcome(call);
    results[name] = last;
  }

  console.log(JSON.stringify({ results }));
}

render(() => (
  <view key="page" style={{ widthPercent: 100, heightPercent: 100, fill: "#202428" }}>
    <view
      key="box"
      ref={(node) => {
        box = node;
      }}
      style={{ positionType: "absolute", left: 0, top: 0, width: width(), height: 20, fill: "#3b82f6" }}
    />
    <view key="raw" style={{ positionType: "absolute", left: 20, top: 100, width: 60, height: 40, fill: "#22c55e" }} onPress={readAfterWrite} />
    <view key="loop" style={{ positionType: "absolute", left: 100, top: 100, width: 60, height: 40, fill: "#f59e0b" }} onPress={loop} />
    <view key="sig" style={{ positionType: "absolute", left: 180, top: 100, width: 60, height: 40, fill: "#ef4444" }} onPress={signatures} />
  </view>
));
