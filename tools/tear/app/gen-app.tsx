import { For, Show, flush, render, setProp } from "@scx/solid";
import { Pressable, Text, View } from "@scx/primitives";

import type { Child, SceneNode } from "@scx/solid";

import { childrenOf } from "../gen/spec.ts";
import { apply, item, must } from "./edit-store.ts";
import type { Item } from "./edit-store.ts";
import type { Launched } from "../gen/edits.ts";
import type { Primitive } from "../gen/spec.ts";

/**
 * The one app every generated case runs (tools/tear, T1 and T2): it reads its spec from `scxLaunch.spec` and builds the tree with the
 * primitives, one entry of the spec to one primitive. After the mount, `scxNextEdit()` applies the next concrete edit (gen/edits.ts)
 * to the signals the entries read, and flushes; the host calls it once per edit. It holds no logic of its own, so a tree that is wrong
 * is the engine's or the package's doing. gen/print-app.ts writes the same spec as an ordinary app.tsx.
 */

function launched(): Launched {
  // SAFETY: the host sets scxLaunch before it runs this script (tools/tear/hosts), and the spec in it is a resolved JSON spec.
  const launch = (globalThis as { scxLaunch?: { spec?: Launched } }).scxLaunch;

  if (launch?.spec === undefined) throw new Error("gen-app: scxLaunch.spec is missing");

  return launch.spec;
}

// SAFETY: the result of For and Show is what the JSX of a parent takes as a child or a node; the two names are the types' own.
const asChild = <T,>(value: T): Child => value as Child;

// SAFETY: as above.
const asNode = <T,>(value: T): SceneNode => value as SceneNode;

/** A child slot that never holds anything. */
const nothing = (): Child => asChild([]);

function Entry(props: { readonly item: Item }) {
  const it = props.item;
  // Read inside the parent's JSX, so a parent is made before its children, as a printed app's template makes them.
  const children = () => asChild(For({ get each() { return it.kids[0](); }, children: (child: Item) => asNode(Entry({ item: child })) }));

  const keep = (node: SceneNode) => {
    it.node = node;

    for (const entry of it.props) setProp(node, entry.key, entry.value);
  };

  const entry = (kind: Primitive): SceneNode =>
        kind === "TextInput" ? (
          <text_input key={it.key} style={it.style[0]()} ref={keep} />
        ) : kind === "Text" ? (
          <Text key={it.key} style={it.style[0]()} ref={keep}>
            {it.text[0]()}
          </Text>
        ) : kind === "View" && it.key !== undefined ? (
          // Two dynamic children make Solid put an empty marker node before each, which the package must not send to the engine.
          <view key={it.key} style={it.style[0]()} ref={keep}>
            {children()}
            {nothing()}
          </view>
        ) : kind === "View" ? (
          <View key={it.key} style={it.style[0]()} ref={keep}>
            {children()}
          </View>
        ) : (
          <Pressable key={it.key} style={it.style[0]()} ref={keep} disabled={it.disabled[0]()} onPress={it.handler[0]() ? () => undefined : undefined}>
            {children()}
          </Pressable>
        );

  // A kind that changes makes a new node under the same key (Show, keyed on the kind).
  return asNode(Show({ get when() { return it.kind[0](); }, keyed: true, children: entry }));
}

function build(spec: Launched, index: number): Item {
  const node = must(spec.nodes[index], "node " + String(index));

  return item(node, childrenOf(spec, index).map((child) => build(spec, child)));
}

const spec = launched();
const root = build(spec, 0);
let applied = 0;

function nextEdit(): void {
  apply(root, must(spec.edits[applied++], "edit " + String(applied)));
  flush();
}

// SAFETY: every host puts the engine's read calls on __scx_host (packages/solid/src/host.ts).
const reads = () => must((globalThis as { __scx_host?: { hitTest: (x: number, y: number) => number } }).__scx_host, "__scx_host");

/** The timers are due together, so each commits a batch of its own and no frame comes between. */
function schedule(): void {
  for (const work of spec.timers ?? []) {
    setTimeout(() => {
      for (const each of work) {
        if (each === "read") reads().hitTest(1, 1);
        else nextEdit();
      }
    }, 0);
  }
}

// SAFETY: the host calls these by name (hosts/native.ts, hosts/wasm.ts); the types say what they are.
Object.assign(globalThis, {
  scxEditCount: spec.edits.length,
  scxNextEdit: nextEdit,
  scxSchedule: schedule,
});

render(() => <Entry item={root} />);
