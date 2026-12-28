/**
 * A tree laid out after an edit is the tree laid out fresh, also when the edit moves a size by less than Yoga's tolerance (D-67,
 * third_party/patches/yoga-exact-cache.patch). A 200-point box holds 2,000 rows of 1% height. Growing it by 0.009 points grows each
 * row by 0.00009, which Yoga's cache takes as "the same size" at 0.0001, and the error adds up over the rows.
 *
 * Without the patch (Windows, WARP) the last row is 0.10 points off and about 5,100 pixels differ by more than 2 levels.
 *
 * Ways this test can prove nothing, and the check for each:
 *  1. The edit does nothing, so both apps show the box at 200. -> the last row of the fresh start is lower than at 200.
 *  2. The rows are not in the picture. -> the picture of the View rows before the edit differs from the one after it.
 *  3. Views and Texts take different paths through Yoga's cache, and only one is tried. -> both kinds.
 *  4. The WebAssembly run lays out once, after the edit, and never meets the cache. -> it lays out before the edit too.
 *  5. Two adapters round differently. -> Windows draws every picture on WARP.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { resolveSpec } from "../tear/gen/edits.ts";
import { genAppBundle } from "../tear/hosts/bundle.ts";
import { nextEdit, openNative } from "../tear/hosts/native.ts";
import { normalized } from "../tear/hosts/observe.ts";
import { runLaunched, runOnWasm, SHIPPED } from "../tear/hosts/wasm.ts";
import { SITE } from "../web/build.ts";
import { BACKENDS } from "./js.ts";

import type { Dumped } from "../tear/gen/boxes.ts";
import type { AppSpec, NodeSpec } from "../tear/gen/spec.ts";
import type { NativeHost } from "../tear/hosts/native.ts";
import type { Backend } from "./js.ts";

const TIMEOUT_MS = 120_000;
const ARTIFACTS = resolve("artifacts", "e2e", "layout-exact");
const ROWS = 2000;
const HEIGHT = 200;
const GROWN = 200.009;
const ROW_POINTS = 2;

/** How much of the rows' end is on screen; the rest is above the window. */
const ON_SCREEN = 100;
const BYTES_PER_PIXEL = 4;

/** The rows are summed in 32-bit floats, which round each step: the last one moves by 0.10 points, not by the exact 0.18. */
const LEAST_MOVE = 0.05;

type RowKind = "View" | "Text";

function row(kind: RowKind, index: number): NodeSpec {
  const height = { key: "heightPercent", value: 1 };

  return kind === "Text" ? { parent: 1, kind, text: "a", style: [height] } : { parent: 1, kind, style: [height, { key: "fill", value: index % 2 === 0 ? "#000000" : "#ffffff" }] };
}

function rowsApp(kind: RowKind, height: number, edits: AppSpec["edits"] = []): AppSpec {
  return {
    nodes: [
      { parent: -1, kind: "View", style: [{ key: "absolute", value: [0, ON_SCREEN - ROWS * ROW_POINTS] }, { key: "width", value: 100 }, { key: "height", value: height }] },
      { parent: 0, kind: "View", style: [{ key: "heightPercent", value: 100 }] },
      ...Array.from({ length: ROWS }, (_unused, index) => row(kind, index)),
    ],
    edits,
  };
}

/** The top of the last row, from the dump. */
function lastRowTop(tree: string): number {
  const rowsOf = (node: Dumped): readonly Dumped[] => {
    const children = node.children ?? [];

    return children.length === ROWS ? children : children.flatMap(rowsOf);
  };

  // SAFETY: the tree dump is one JSON object, its root node (schema/generated/tree-dump.schema.json).
  const rect = rowsOf(JSON.parse(tree) as Dumped).at(-1)?.rect;

  if (rect === undefined) throw new Error(`the dump has no parent of ${ROWS} rows`);

  return rect.y;
}

type Seen = { readonly tree: string; readonly pixels: Buffer };

async function see(host: NativeHost, name: string): Promise<Seen> {
  const raw = join(ARTIFACTS, `${name}.raw`);
  const tree = await host.tree();

  await host.snap({ raw, png: join(ARTIFACTS, `${name}.png`) });

  return { tree, pixels: readFileSync(raw) };
}

/** Opens the app, looks at it, runs its edits and looks again. */
async function lookAt(backend: Backend, name: string, spec: AppSpec): Promise<{ readonly mounted: Seen; readonly edited: Seen }> {
  const host = await openNative(backend, await genAppBundle(), spec, { env: process.platform === "win32" ? { SCX_GPU_ADAPTER: "warp" } : {} });

  try {
    const mounted = await see(host, `${name}-mounted`);

    for (const _edit of spec.edits ?? []) await nextEdit(host);

    return { mounted, edited: await see(host, name) };
  } finally {
    await host.close();
  }
}

function differingPixels(a: Buffer, b: Buffer): number {
  let count = 0;

  for (let at = 0; at < a.length; at += BYTES_PER_PIXEL) {
    if (a.compare(b, at, at + BYTES_PER_PIXEL, at, at + BYTES_PER_PIXEL) !== 0) count += 1;
  }

  return count;
}

const GROW = { op: "style", a: 0, b: 0, c: 0, entry: { key: "height", value: GROWN }, flag: true } as const;

/** Ubuntu has no native build and always has the module; the Windows and macOS check jobs have no module, and their tear jobs do. */
const ON_LINUX = process.platform === "linux";
const MODULE_MISSING = !existsSync(join(SITE, "scx.wasm"));

describe("a small change of size", () => {
  mkdirSync(ARTIFACTS, { recursive: true });

  describe.skipIf(ON_LINUX).each(BACKENDS.map((backend) => [backend.name, backend] as const))("on %s", (name, backend) => {
    test.each(["View", "Text"] as const)("[layout-is-exact] 2,000 %s rows after an edit are where a fresh start puts them", async (kind) => {
      const { mounted, edited } = await lookAt(backend, `${name}-${kind}-edited`, rowsApp(kind, HEIGHT, [GROW]));
      const { edited: fresh } = await lookAt(backend, `${name}-${kind}-fresh`, rowsApp(kind, GROWN));

      expect(lastRowTop(fresh.tree) - lastRowTop(mounted.tree)).toBeGreaterThan(LEAST_MOVE);
      expect(lastRowTop(edited.tree)).toBe(lastRowTop(fresh.tree));
      expect(normalized(edited.tree) === normalized(fresh.tree)).toBe(true);
      expect(edited.pixels.length).toBe(fresh.pixels.length);
      expect(differingPixels(edited.pixels, fresh.pixels)).toBe(0);

      // A line of text is drawn on whole pixels, so its picture does not show a move this small; the boxes do.
      if (kind === "View") expect(differingPixels(mounted.pixels, edited.pixels)).toBeGreaterThan(0);
    }, TIMEOUT_MS);
  });

  test.skipIf(MODULE_MISSING && !ON_LINUX).each(["View", "Text"] as const)("[layout-is-exact] the same %s rows on the WebAssembly module", async (kind) => {
    const bundle = await genAppBundle();
    // The hit test lays the mounted app out before the edit; without it the module lays out once, after the edit.
    const edited = await runLaunched(bundle, { ...resolveSpec(rowsApp(kind, HEIGHT, [GROW])).resolved, timers: [["read", "edit"]] }, SHIPPED);
    const mounted = await runOnWasm(bundle, rowsApp(kind, HEIGHT));
    const fresh = await runOnWasm(bundle, rowsApp(kind, GROWN));

    for (const run of [edited, mounted, fresh]) expect([...run.errors, run.refusal].join("")).toBe("");
    expect(lastRowTop(fresh.tree) - lastRowTop(mounted.tree)).toBeGreaterThan(LEAST_MOVE);
    expect(lastRowTop(edited.tree)).toBe(lastRowTop(fresh.tree));
    expect(normalized(edited.tree) === normalized(fresh.tree)).toBe(true);
  }, TIMEOUT_MS);
});
