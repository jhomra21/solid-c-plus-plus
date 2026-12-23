/**
 * The apps of the input and timer models (tools/tear, T3), and the actions that use them. A model draws a list of raw nodes as the
 * argument of its first action (the mount); `normalise` makes a valid app of it, so every drawn list and every shrunk one is valid
 * by construction ([valid-by-construction] as for T1): a parent is an earlier node, never a Text; a handler only on a Pressable.
 * Handlers come from a closed set (design section 3.1), and nothing else about an app is drawn.
 */

export type Kind = "View" | "Pressable" | "Text";

export type HandlerKind = "none" | "style" | "text" | "removeSelf" | "removeSibling" | "addChild" | "timer" | "throw";

export const HANDLERS: readonly HandlerKind[] = ["none", "style", "text", "removeSelf", "removeSibling", "addChild", "timer", "throw"];

/** Delays the generators use: a zero, a one, a tie-maker, the frame, and longer ones. */
export const DELAYS: readonly number[] = [0, 1, 4, 16, 50, 100, 400];

export type RawNode = {
  readonly parent: number;
  readonly kind: Kind;
  readonly w: number;
  readonly h: number;
  readonly abs: readonly [number, number] | null;
  readonly handler: HandlerKind;
  readonly delay: number;
};

export type InputNode = {
  readonly parent: number;
  readonly kind: Kind;
  readonly key: string;
  readonly width: number | undefined;
  readonly height: number | undefined;
  readonly abs: { readonly left: number; readonly top: number } | undefined;
  readonly clip: boolean;
  readonly handler: HandlerKind;
  readonly delay: number;
  readonly text: string | undefined;
  readonly fill: `#${string}`;
};

export type InputSpec = { readonly nodes: readonly InputNode[] };

const PALETTE: readonly `#${string}`[] = ["#d94f4fff", "#4f9ad9ff", "#58b368ff", "#e0b84aff", "#9b6bd1ff", "#e07b39ff", "#3fbfbfff", "#c8c8c8ff"];

export const PALETTE_SIZE = PALETTE.length;

export function paletteColor(index: number): `#${string}` {
  return PALETTE[index % PALETTE.length] ?? "#ffffffff";
}

/** The whole app of a model that needs no tree: a root and nothing else. */
export const ROOT_ONLY: InputSpec = { nodes: [root()] };

function root(): InputNode {
  return { parent: -1, kind: "View", key: "n0", width: 400, height: 360, abs: undefined, clip: false, handler: "none", delay: 0, text: undefined, fill: "#202428ff" };
}

function parentOf(nodes: readonly InputNode[], wanted: number, index: number): number {
  let parent = Math.min(wanted, index - 1);

  while (nodes[parent]?.kind === "Text") parent = nodes[parent]?.parent ?? 0;

  return Math.max(0, parent);
}

/** The app of a drawn list: node 0 is the fixed root, node i + 1 is raw node i. */
export function normalise(raw: readonly RawNode[]): InputSpec {
  const nodes: InputNode[] = [root()];

  for (const [at, node] of raw.entries()) {
    const index = at + 1;
    const text = node.kind === "Text";
    const pressable = node.kind === "Pressable";
    const absolute = node.abs === null || text ? undefined : { left: node.abs[0] * 40, top: node.abs[1] * 35 };

    nodes.push({
      parent: parentOf(nodes, node.parent, index),
      kind: node.kind,
      key: "n" + String(index),
      width: text ? undefined : 30 + node.w * 15,
      height: text ? undefined : 20 + node.h * 10,
      abs: absolute,
      clip: node.kind === "View" && node.w % 2 === 0,
      handler: pressable ? node.handler : "none",
      delay: node.delay,
      text: text ? "t" + String(index) : undefined,
      fill: paletteColor(index),
    });
  }

  return { nodes };
}

/** A line the app writes (tools/tear/app/input-app.tsx, log()); `n` and `t` are its running number and `performance.now()`. */
export type AppLine = {
  readonly n: number;
  readonly t: number;
  readonly k: string;
  /** Which generated app wrote it, when the host named one (the reload model: `A` before a reload, `B` after). */
  readonly app?: string;
  readonly id?: number;
  readonly delay?: number;
  readonly mode?: "t" | "i";
  readonly arm?: number;
  readonly label?: string;
  readonly known?: boolean;
  readonly th?: boolean;
  readonly key?: string;
  readonly keys?: readonly string[];
  readonly h?: string;
  readonly name?: string;
  readonly parent?: string;
};

/** The style a node is mounted with (the app writes it; a handler may change the fill). */
export type NodeStyle = { width?: number; height?: number; fill?: `#${string}`; clip?: true; positionType?: "absolute"; left?: number; top?: number };

export function styleOf(node: InputNode): NodeStyle {
  const style: NodeStyle = {};

  if (node.width !== undefined) style.width = node.width;

  if (node.height !== undefined) style.height = node.height;

  if (node.kind !== "Text") style.fill = node.fill;

  if (node.clip) style.clip = true;

  if (node.abs !== undefined) {
    style.positionType = "absolute";
    style.left = node.abs.left;
    style.top = node.abs.top;
  }

  return style;
}

function element(spec: InputSpec, index: number, depth: number): string {
  const node = spec.nodes[index];

  if (node === undefined) throw new Error("input-spec: no node " + String(index));
  const pad = "  ".repeat(depth);
  const key = " key=" + JSON.stringify(node.key);
  const style = " style={" + JSON.stringify(styleOf(node)) + "}";
  const press = node.kind === "Pressable" && node.handler !== "none" ? " onPress={() => " + (node.handler === "throw" ? "throwing" : node.handler) + "(" + JSON.stringify(node.key) + ")}" : "";
  const open = "<" + node.kind + key + style + press;

  if (node.kind === "Text") return pad + open + ">{" + JSON.stringify(node.text ?? "") + "}</Text>";
  const kids = spec.nodes.flatMap((child, at) => (child.parent === index ? [at] : []));

  if (kids.length === 0) return pad + open + " />";

  return [pad + open + ">", ...kids.map((kid) => element(spec, kid, depth + 1)), pad + "</" + node.kind + ">"].join("\n");
}

/** The app as source a person can read: the tree with its handlers named (what each does is in the header). */
export function printInputApp(spec: InputSpec): string {
  return [
    "// The generated app of tools/tear/app/input-app.tsx. Each handler is one of a closed set, here written as a call:",
    "//   style(key): change the node's fill; text(key): change the text of its first Text; removeSelf(key); removeSibling(key): the next",
    "//   sibling, else the previous; addChild(key): a new Pressable child; timer(key): setTimeout(log, delay); throwing(key): throw an Error.",
    "// Every handler first writes a log line (console.log of a JSON line), which is what the model reads.",
    'import { render } from "@scx/solid";',
    'import { Pressable, Text, View } from "@scx/primitives";',
    "",
    "declare function style(key: string): void;",
    "declare function text(key: string): void;",
    "declare function removeSelf(key: string): void;",
    "declare function removeSibling(key: string): void;",
    "declare function addChild(key: string): void;",
    "declare function timer(key: string): void;",
    "declare function throwing(key: string): void;",
    "",
    "render(() => (",
    element(spec, 0, 1),
    "));",
    "",
  ].join("\n");
}
