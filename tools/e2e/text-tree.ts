/**
 * Texts in a real tree for tools/e2e/text-wrap.test.ts: a spec run by a small Solid app (fixtures/text-wrap) on the native host, what it
 * painted for each text, and what the same text is when the text engine lays it out by itself (scx-text-lab-cli).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { readScene } from "../ref/scene.ts";
import { buildScript } from "../tear/hosts/bundle.ts";
import { openNativeJson } from "../tear/hosts/native.ts";
import { flatten } from "./examples.ts";
import { DEFAULT_BACKEND } from "./js.ts";
import { layoutOf, layouts } from "./text-lab.ts";

import type { NativeHost, Options, Snap, TextWork } from "../tear/hosts/native.ts";
import type { Dump } from "./examples.ts";
import type { AppSpec, NodeSpec, Step } from "./fixtures/text-wrap/spec.ts";
import type { Layout, Style } from "./text-lab.ts";

export const LINE_HEIGHT = 20;
export const FONT_SIZE = 16;

let bundled: Promise<string> | undefined;

export function appBundle(): Promise<string> {
  bundled ??= buildScript(join("tools", "e2e", "fixtures", "text-wrap", "app.tsx"), undefined);

  return bundled;
}

/** x, y, width and height of a glyph, in device pixels. */
export type GlyphBox = readonly [number, number, number, number];

const textsIn = (node: NodeSpec): NodeSpec[] => (node.type === "text" ? [node] : (node.children ?? []).flatMap(textsIn));

/** A text with a line height that is a whole number, so a line's place is known without the font. */
export const text = (key: string, content: string | readonly string[], more: Partial<NodeSpec> = {}): NodeSpec => ({
  type: "text",
  key,
  text: [content].flat(),
  ...more,
  style: { fontSize: FONT_SIZE, lineHeight: LINE_HEIGHT, ...more.style },
});

export const view = (key: string, style: NonNullable<NodeSpec["style"]>, ...children: readonly NodeSpec[]): NodeSpec => ({ type: "view", key, style, children });

/** Gives each text a color of its own, by which its glyphs are known in the picture. */
function colored(root: NodeSpec): NodeSpec {
  const keys = textsIn(root).map((node) => node.key);

  const visit = (node: NodeSpec): NodeSpec =>
    node.type === "text"
      ? { ...node, style: { ...node.style, textColor: `#ff${(keys.indexOf(node.key) + 1).toString(16).padStart(4, "0")}` } }
      : { ...node, children: (node.children ?? []).map(visit) };

  return visit(root);
}

const specOf = (root: NodeSpec, steps: readonly Step[], start: number): AppSpec => ({ root: colored(root), steps, start });

export class TextTree {
  readonly host: NativeHost;
  private readonly keys: readonly string[];
  private shots = 0;

  constructor(host: NativeHost, root: NodeSpec) {
    this.host = host;
    this.keys = textsIn(root).map((node) => node.key);
  }

  async next(): Promise<void> {
    await this.host.step({ step: "call", fn: "scxDo.next" });
    const { errors, invariants } = await this.host.state();

    if (errors > 0 || (invariants ?? "") !== "") throw new Error(`the app has ${errors} errors, invariants: ${invariants}: ${this.host.stderrText()}`);
  }

  async tree(): Promise<Dump> {
    // SAFETY: the dump is the tree JSON of engine/tree/src/dump.cc.
    return JSON.parse(await this.host.tree()) as Dump;
  }

  async work(): Promise<TextWork> {
    // SAFETY: the reply has every field of TextWork (engine/scx/src/drive.cc, `text_work`).
    const { passes, measures, read, misses, hits, evictions, atlasResets } = (await this.host.step({ step: "text-work" })) as TextWork;

    return { passes, measures, read, misses, hits, evictions, atlasResets };
  }

  snap(options: Parameters<NativeHost["snap"]>[0] = {}): Promise<Snap> {
    return this.host.snap(options);
  }

  /** The glyphs of each text in the order they were painted. Culled lines have none. */
  async painted(options: Parameters<NativeHost["snap"]>[0] = {}): Promise<Map<string, GlyphBox[]>> {
    this.shots += 1;
    const scene = join(this.host.directory, `painted-${this.shots}.scene`);

    await this.host.snap({ ...options, scene });
    const found = new Map<string, GlyphBox[]>(this.keys.map((key) => [key, []]));

    for (const { color, rect } of readScene(new Uint8Array(readFileSync(scene))).glyphs) {
      const key = this.keys[(color[1] * 256) + color[2] - 1];

      if (key === undefined) throw new Error(`a glyph has the color ${color.join()} of no text`);
      found.get(key)?.push([rect[0], rect[1], rect[2], rect[3]]);
    }

    return found;
  }
}

/** Runs `use` on the tree of a spec. Every frame it draws is checked against a full compare (SCX_DAMAGE_CHECK). */
export async function withTree<Result>(root: NodeSpec, steps: readonly Step[], use: (tree: TextTree) => Promise<Result>, options: Options & { readonly start?: number } = {}): Promise<Result> {
  const { start = 0, ...rest } = options;
  const host = await openNativeJson(DEFAULT_BACKEND, await appBundle(), JSON.stringify(specOf(root, steps, start)), { size: { width: 320, height: 200 }, ...rest, env: { SCX_DAMAGE_CHECK: "1", ...rest.env } });

  try {
    return await use(new TextTree(host, root));
  } finally {
    await host.close();
  }
}

export const specJson = (root: NodeSpec, steps: readonly Step[] = []): string => JSON.stringify(specOf(root, steps, 0));

/** A dump without the ids, which depend on the order nodes were made in. */
export const withoutNodeIds = (tree: Dump): string => JSON.stringify(tree).replaceAll(/"id":\d+,/gu, "");

export type Rect = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };

export function rectOf(tree: Dump, key: string): Rect {
  const rect = flatten(tree).find((node) => node.key === key)?.rect;

  if (rect === undefined) throw new Error(`the tree has no ${key}`);

  return rect;
}

/**
 * Takes every step on one tree with a frame after each, and compares the tree and the pixels with those of a tree that starts in that
 * state. Returns the number of pictures that differ from the one before, so a case can say that it changed something.
 */
export async function editedEqualsFresh(root: NodeSpec, steps: readonly Step[], options: Options = {}): Promise<number> {
  const edited = await withTree(root, steps, async (tree) => {
    const states = [{ dump: withoutNodeIds(await tree.tree()), picture: (await tree.snap()).sha256 }];

    for (const _step of steps) {
      await tree.next();
      const picture = (await tree.snap()).sha256;

      if ((await tree.snap({ cold: true })).sha256 !== picture) throw new Error(`step ${states.length}: a whole paint is another picture`);
      states.push({ dump: withoutNodeIds(await tree.tree()), picture });
    }

    return states;
  }, options);

  for (const [start, state] of edited.entries()) {
    const fresh = await withTree(root, steps, async (tree) => ({ dump: withoutNodeIds(await tree.tree()), picture: (await tree.snap()).sha256 }), { ...options, start });

    if (fresh.dump !== state.dump) throw new Error(`after step ${start} the tree is not the fresh one:\n${state.dump}\n${fresh.dump}`);

    if (fresh.picture !== state.picture) throw new Error(`after step ${start} the picture is not the fresh one`);
  }

  return edited.filter((state, at) => at > 0 && state.picture !== edited[at - 1]?.picture).length;
}

/** The layout of a text at the font of `text()`, at scale 1, with its glyphs. */
export async function direct(content: string, style: Style = {}): Promise<Layout> {
  const [layout] = await layouts([layoutOf(content, { size_units: FONT_SIZE * 64, line_height: LINE_HEIGHT, detail: "glyphs", ...style })]);

  if (layout === undefined) throw new Error("no layout");

  return layout;
}

/** Where the glyphs of a layout are when it is painted from a corner. */
export const placed = (layout: Layout, x: number, y: number): GlyphBox[] =>
  layout.lines.flatMap((line) => line.glyphs.map(([left, top, width, height]): GlyphBox => [x + line.x + left, y + line.baseline + top, width, height]));

/** The glyphs of a text cut where a direct layout ends its lines: the same number for each, by their order. */
export function linesOf(glyphs: readonly GlyphBox[], layout: Layout): GlyphBox[][] {
  let at = 0;

  return layout.lines.map((line) => {
    at += line.glyphs.length;

    return glyphs.slice(at - line.glyphs.length, at);
  });
}
