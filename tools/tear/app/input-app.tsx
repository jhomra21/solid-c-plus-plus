import { For, createSignal, flush, render } from "@scx/solid";
import { Pressable, Text, View } from "@scx/primitives";

import type { Child, SceneNode, Style } from "@scx/solid";

import { paletteColor, styleOf } from "../gen/input-spec.ts";
import type { AppLine, HandlerKind, InputNode, InputSpec } from "../gen/input-spec.ts";

/**
 * The app of the input and timer models (tools/tear, T3). It reads its spec from `scxLaunch.spec` and builds the tree with the
 * primitives. Handlers are a closed set (gen/input-spec.ts). The app has no promises, so the order in which an engine drains them
 * (D-44) cannot show. Everything the models check, the app writes as one JSON line on the console, each with a running number `n` and
 * `performance.now()` as `t`; the host reads those lines at step boundaries. Commands come in as calls of `scxDo.<name>` (the
 * drive step `call` takes no argument, so the arguments are in the name): set_<label>_<delay>_<t|i>_<then>, clear_<label>, now,
 * remove_<key>. `then` is what the timer's callback does: n nothing, s<delay> set a timer, c<label> clear a slot, t throw.
 */

type Cell<T> = readonly [() => T, (value: T) => void];

// SAFETY: createSignal(value) is a getter and a setter of the value's type; the cell type names the two.
const cell = createSignal as <T>(value: T) => Cell<T>;

// SAFETY: the result of For is what the JSX of a parent takes as a child or a node.
const asChild = <T,>(value: T): Child => value as Child;

// SAFETY: as above, for the node of an Entry.
const asNode = <T,>(value: T): SceneNode => value as SceneNode;

type Item = {
  readonly key: string;
  readonly kind: InputNode["kind"];
  readonly handler: HandlerKind;
  readonly delay: number;
  readonly style: Cell<Style>;
  readonly text: Cell<string>;
  readonly kids: Cell<readonly Item[]>;
  readonly parent: Item | undefined;
  alive: boolean;
};

type Slot = { readonly id: number; readonly mode: "t" | "i" };

// SAFETY: scxLaunch is the global the host sets before the bundle (tools/tear/hosts/native.ts, session.ts); its spec is an InputSpec.
const launch = (globalThis as { scxLaunch?: { spec?: InputSpec; app?: string } }).scxLaunch;
const spec = launch?.spec;

if (spec === undefined) throw new Error("input-app: scxLaunch.spec is missing");

let lines = 0;

function log(line: Omit<AppLine, "n" | "t">): number {
  const n = lines;

  lines += 1;
  const app = launch?.app;

  console.log(JSON.stringify(app === undefined ? { n, t: performance.now(), ...line } : { n, t: performance.now(), app, ...line }));

  return n;
}

const items = new Map<string, Item>();
let added = 0;
let fills = 0;

function make(node: Pick<InputNode, "key" | "kind" | "handler" | "delay" | "text">, style: Style, parent: Item | undefined): Item {
  const made: Item = { key: node.key, kind: node.kind, handler: node.handler, delay: node.delay, style: cell(style), text: cell(node.text ?? ""), kids: cell<readonly Item[]>([]), parent, alive: true };

  items.set(node.key, made);

  return made;
}

function build(index: number, parent: Item | undefined): Item {
  const node = spec?.nodes[index];

  if (node === undefined) throw new Error("input-app: no node " + String(index));
  const made = make(node, styleOf(node), parent);
  const kids = (spec?.nodes ?? []).flatMap((child, at) => (child.parent === index ? [at] : []));

  made.kids[1](kids.map((kid) => build(kid, made)));

  return made;
}

function subtreeKeys(item: Item): string[] {
  return [item.key, ...item.kids[0]().flatMap(subtreeKeys)];
}

function markDead(item: Item): void {
  item.alive = false;

  for (const kid of item.kids[0]()) markDead(kid);
}

function remove(item: Item): void {
  const parent = item.parent;

  if (parent === undefined || !item.alive) return;
  parent.kids[1](parent.kids[0]().filter((kid) => kid !== item));
  const keys = subtreeKeys(item);

  markDead(item);
  flush();
  log({ k: "removed", keys });
}

function firstText(item: Item): Item | undefined {
  if (item.kind === "Text") return item;

  for (const kid of item.kids[0]()) {
    const found = firstText(kid);

    if (found !== undefined) return found;
  }

  return undefined;
}

const slots = new Map<number, Slot>();

type Armed = { id: number; arm: number };

/** A timer: the `set` line is written after the engine armed it, `arm` is where its present arming is in the log. */
function arm(label: string, delay: number, mode: "t" | "i", then: string): Armed {
  const armed: Armed = { id: 0, arm: 0 };

  const callback = (): void => {
    const n = log({ k: "fire", label, id: armed.id, arm: armed.arm, th: then === "t" });

    armed.arm = n;

    if (then === "t") throw new Error("timer-throw " + label);

    if (then.startsWith("s")) arm("c" + String(lines), Number(then.slice(1)), "t", "n");

    if (then.startsWith("c")) clearLabel(Number(then.slice(1)));
  };

  armed.id = Number(mode === "i" ? setInterval(callback, delay) : setTimeout(callback, delay));
  armed.arm = log({ k: "set", label, id: armed.id, delay, mode });

  return armed;
}

function clearLabel(label: number): void {
  const slot = slots.get(label);
  const id = slot?.id ?? 900_000 + label;

  log({ k: "clear", id, known: slot !== undefined });

  if (slot?.mode === "i") clearInterval(id);
  else clearTimeout(id);
}

function press(item: Item): void {
  const siblings = item.parent?.kids[0]() ?? [];
  const at = siblings.indexOf(item);

  switch (item.handler) {
    case "style":
      fills += 1;
      item.style[1]({ ...item.style[0](), fill: paletteColor(fills + 3) });
      flush();
      break;
    case "text": {
      const target = firstText(item);

      target?.text[1](target.text[0]() + "!");
      flush();
      break;
    }

    case "removeSelf":
      remove(item);
      break;
    case "removeSibling": {
      const sibling = siblings[at + 1] ?? siblings[at - 1];

      if (sibling !== undefined) remove(sibling);
      break;
    }

    case "addChild": {
      const key = "a" + String(added);

      added += 1;
      const child = make({ key, kind: "Pressable", handler: "style", delay: 0, text: undefined }, { width: 24, height: 24, fill: paletteColor(added) }, item);

      item.kids[1]([...item.kids[0](), child]);
      flush();
      log({ k: "added", key, parent: item.key, h: "style" });
      break;
    }

    case "timer":
      arm("h:" + item.key, item.delay, "t", "n");
      break;
    case "throw":
      throw new Error("handler-throw " + item.key);
    case "none":
      break;
  }
}

function onPress(item: Item): (() => void) | undefined {
  if (item.handler === "none") return undefined;

  return () => {
    log({ k: "press", key: item.key, h: item.handler });
    press(item);
  };
}

function Entry(props: { readonly item: Item }) {
  const it = props.item;

  const children = () =>
    asChild(
      For({
        get each() {
          return it.kids[0]();
        },
        children: (child: Item) => asNode(Entry({ item: child })),
      }),
    );

  return asNode(
    it.kind === "Text" ? (
      <Text key={it.key} style={it.style[0]()}>
        {it.text[0]()}
      </Text>
    ) : it.kind === "View" ? (
      <View key={it.key} style={it.style[0]()}>
        {children()}
      </View>
    ) : (
      <Pressable key={it.key} style={it.style[0]()} onPress={onPress(it)}>
        {children()}
      </Pressable>
    ),
  );
}

function setCommand(parts: readonly string[]): void {
  const [, first, second, mode, after] = parts;
  const label = Number(first);
  const kind = mode === "i" ? "i" : "t";

  slots.set(label, { id: 0, mode: kind });
  const armed = arm("s" + String(label), Number(second), kind, after ?? "n");

  slots.set(label, { id: armed.id, mode: kind });
}

function removeCommand(name: string): void {
  const found = items.get(name.slice("remove_".length));

  if (found !== undefined) remove(found);
}

function command(name: string): void {
  // A marker is a barrier for the host (it reads the console through a pipe); it is not part of the log.
  if (name.startsWith("mark_")) {
    console.log(JSON.stringify({ mark: name }));

    return;
  }

  log({ k: "cmd", name });
  const parts = name.split("_");

  switch (parts[0]) {
    case "set":
      setCommand(parts);
      break;
    case "clear":
      clearLabel(Number(parts[1]));
      break;
    case "remove":
      removeCommand(name);
      break;
    case "now":
      break;
    default:
      throw new Error("input-app: no command " + name);
  }
}

// SAFETY: the host calls scxDo.<name> (the drive step call resolves the dotted path; a Proxy answers every name).
Object.assign(globalThis, {
  scxDo: new Proxy(
    {},
    {
      get: (_target, name) => () => command(String(name)),
    },
  ),
});

render(() => <Entry item={build(0, undefined)} />);
