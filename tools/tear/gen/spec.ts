import type { RawEdit } from "./edits.ts";
import type { Json } from "./values.ts";

/**
 * The app spec of tools/tear (T1): a flat list of nodes, each with the index of its parent. It is the whole input of a generated
 * app: the `gen-app` bundle builds the tree from it, the printer writes it as `app.tsx`, and the rules shrink it. A flat list
 * shrinks well (drop a node, drop an entry) and a spec is plain JSON, so it travels as one string to the native host.
 */

/** TextInput has no public component before Phase 3 M8: a generated app writes the <text_input> intrinsic. */
export type Primitive = "View" | "Text" | "Pressable" | "TextInput";

export const PRIMITIVES: readonly Primitive[] = ["View", "Text", "Pressable", "TextInput"];

/** The element type (by schema name) each primitive makes. */
export const ELEMENT_OF: Readonly<Record<Primitive, "view" | "text" | "text_input">> = { View: "view", Text: "text", Pressable: "view", TextInput: "text_input" };

/** A node that holds no element. */
export function isLeaf(kind: Primitive): boolean {
  return kind === "Text" || kind === "TextInput";
}

/** One style entry: a prop or shorthand name and the value an app would write under it. */
export type StyleEntry = { readonly key: string; readonly value: Json };

export type NodeSpec = {
  /** Index of the parent in the list, before this node's own index; -1 for the root. */
  readonly parent: number;
  readonly kind: Primitive;
  /** The node's `key` prop; the same name can be on several nodes. */
  readonly key?: string;
  readonly style: readonly StyleEntry[];
  /** Set on the element by name, not in its style: element props other than `key`, and fontFamily (no style block holds a string). */
  readonly props?: readonly StyleEntry[];
  /** The text of a Text node. Only a Text has it. */
  readonly text?: string;
  /** Pressable only: whether it has an onPress, and whether it is disabled. Neither changes the tree. */
  readonly handler?: boolean;
  readonly disabled?: boolean;
};

/** The nodes as mounted, and the raw edits that run after (tools/tear/gen/edits.ts); none for a T1 app. */
export type AppSpec = { readonly nodes: readonly NodeSpec[]; readonly edits?: readonly RawEdit[] };

function parentProblem(spec: AppSpec, node: NodeSpec, index: number): string | undefined {
  if (index === 0) return node.parent === -1 && !isLeaf(node.kind) ? undefined : "the first node must be a root View or Pressable with parent -1";
  const parent = spec.nodes[node.parent];

  if (node.parent < 0 || node.parent >= index || parent === undefined) return `node ${index} has parent ${node.parent}, which is not an earlier node`;

  return isLeaf(parent.kind) ? `node ${index} is under a ${parent.kind}` : undefined;
}

function textProblem(node: NodeSpec, index: number): string | undefined {
  if (node.kind !== "Text") return node.text === undefined ? undefined : `node ${index} (${node.kind}) has text`;

  return node.text === undefined ? `node ${index} is a Text with no text` : undefined;
}

/** What a spec is wrong about, or undefined: parents before children, a View root, text only in a Text, no children under a Text or a TextInput. */
export function validateSpec(spec: AppSpec): string | undefined {
  if (spec.nodes.length === 0) return "the spec has no node";

  for (const [index, node] of spec.nodes.entries()) {
    const problem = parentProblem(spec, node, index) ?? textProblem(node, index);

    if (problem !== undefined) return problem;
  }

  return undefined;
}

/** The indices of the children of one node, in order. */
export function childrenOf(spec: { readonly nodes: readonly NodeSpec[] }, index: number): readonly number[] {
  return spec.nodes.flatMap((node, at) => (node.parent === index ? [at] : []));
}

export function depthOf(spec: AppSpec): number {
  const depths: number[] = [];

  for (const [index, node] of spec.nodes.entries()) depths[index] = node.parent < 0 ? 1 : (depths[node.parent] ?? 0) + 1;

  return Math.max(0, ...depths);
}

const TRANSFORM_KEYS = new Set(["translateX", "translateY", "scale", "scaleX", "scaleY", "originX", "originY", "translate", "scaleXy", "origin"]);

function isOn(value: Json): boolean {
  return value === true || value === 1;
}

/** The class of a text, for the coverage shares. The first class that fits. */
export function textClass(text: string): string {
  if (text === "") return "empty";

  if (text.includes("\0")) return "nul";

  if (/(?:[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF])/u.test(text)) return "lone-surrogate";

  if (text.length >= 200) return "long";

  if (text.trim() === "") return "spaces";

  if (/\p{M}/u.test(text)) return "combining";

  if (/\p{Extended_Pictographic}/u.test(text)) return "emoji";

  if (/[^\u0020-\u024F]/u.test(text)) return "non-latin";

  return [...text].length === 1 ? "one-char" : "latin";
}

function styleLabels(entry: StyleEntry): readonly string[] {
  const labels: string[] = [];

  if (entry.key === "clip" && isOn(entry.value)) labels.push("style:clip");

  if (TRANSFORM_KEYS.has(entry.key)) labels.push("style:transform");

  if (entry.key === "absolute" || (entry.key === "positionType" && entry.value === "absolute")) labels.push("style:absolute");

  return labels;
}

function nodeLabels(node: NodeSpec): readonly string[] {
  const text = node.text === undefined ? [] : [`text:${textClass(node.text)}`];

  return [`primitive:${node.kind}`, ...text, ...node.style.flatMap(styleLabels)];
}

/** The coverage labels a spec shows (collect() in the rules, checked by gen/app.test.ts). */
export function labelsOf(spec: AppSpec): readonly string[] {
  const keys = spec.nodes.flatMap((node) => (node.key === undefined ? [] : [node.key]));
  const extent = [...(depthOf(spec) >= 3 ? ["depth:3+"] : []), ...(new Set(keys).size < keys.length ? ["key:collision"] : []), ...(keys.length > 0 ? ["key:present"] : [])];

  return [...new Set([...extent, ...spec.nodes.flatMap(nodeLabels)])];
}

/** Every label a complete run shows. */
export const REQUIRED_LABELS: readonly string[] = [
  "depth:3+",
  "key:collision",
  "key:present",
  "style:clip",
  "style:transform",
  "style:absolute",
  ...PRIMITIVES.map((kind) => `primitive:${kind}`),
  ...["empty", "one-char", "long", "spaces", "non-latin", "combining", "emoji", "lone-surrogate", "nul"].map((name) => `text:${name}`),
];
