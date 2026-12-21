import { readFileSync } from "node:fs";
import { join } from "node:path";

import { BACKENDS } from "../../e2e/js.ts";
import { resolveSpec } from "../gen/edits.ts";
import { genAppBundle } from "./bundle.ts";
import { nextEdit, openNative } from "./native.ts";
import { CHECKS, PIXEL_VIEWPORT } from "./pixels.ts";

import type { AppSpec } from "../gen/spec.ts";

/**
 * The pictures of one process for the metamorphic rules (tear T2): the app mounted, then after each of its edits, every one drawn
 * whole (the cold path, so the retained path is not what is compared) and read back as raw RGBA, with the tree's boxes. All the
 * pictures of an app come from one scx-app child, so two of them differ only by what the edits did: the same device, the same
 * glyph atlas, the same bytes for the same scene.
 */

export type Shot = {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
  /** Every node of the dump in tree order: its id, and "type x y width height" for those that have a box. */
  readonly boxes: readonly { readonly id: number; readonly box: string }[];
};

type Dumped = { readonly id?: number; readonly type: string; readonly rect?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }; readonly children?: readonly Dumped[] };

function boxesOf(tree: string): Shot["boxes"] {
  const out: { id: number; box: string }[] = [];

  const visit = (node: Dumped): void => {
    if (node.rect !== undefined) out.push({ id: node.id ?? -1, box: node.type + " " + [node.rect.x, node.rect.y, node.rect.width, node.rect.height].join(" ") });

    for (const child of node.children ?? []) visit(child);
  };

  // SAFETY: the dump is the tree JSON of engine/tree/src/dump.cc.
  visit(JSON.parse(tree) as Dumped);

  return out;
}

/** The pictures after the mount and after each resolved edit, in one process; `only` lists the steps to draw (all when absent). */
export async function shotsOf(spec: AppSpec, only?: readonly number[]): Promise<readonly Shot[]> {
  const backend = BACKENDS[0];

  if (backend === undefined) throw new Error("no backend");
  const host = await openNative(backend, await genAppBundle(), spec, { size: PIXEL_VIEWPORT, env: CHECKS });
  const shots: Shot[] = [];

  try {
    const count = resolveSpec(spec).resolved.edits.length;

    for (let step = 0; step <= count; step += 1) {
      if (step > 0) await nextEdit(host);

      if (only !== undefined && !only.includes(step)) continue;
      const raw = join(host.directory, "shot" + String(step) + ".rgba");
      const snap = await host.snap({ cold: true, raw });
      const [width, height] = snap.size;
      const rgba = new Uint8Array(readFileSync(raw));

      if (rgba.length !== width * height * 4) throw new Error("the raw picture has " + String(rgba.length) + " bytes, not " + String(width * height * 4));
      shots.push({ width, height, rgba, boxes: boxesOf(await host.tree()) });
    }

    return shots;
  } finally {
    await host.close();
  }
}

export type Delta = { readonly maxDelta: number; readonly differing: number; readonly first: string };

export type Rect = { readonly x: number; readonly y: number; readonly w: number; readonly h: number };

function inside(rect: Rect, x: number, y: number): boolean {
  return x >= rect.x && x < rect.x + rect.w && y >= rect.y && y < rect.y + rect.h;
}

/** The largest difference of one channel between pixel `from` of a and pixel `to` of b (byte offsets). */
function pixelDelta(a: Shot, from: number, b: Shot, to: number): number {
  let worst = 0;

  for (let channel = 0; channel < 4; channel += 1) worst = Math.max(worst, Math.abs((a.rgba[from + channel] ?? 0) - (b.rgba[to + channel] ?? 0)));

  return worst;
}

/**
 * What differs between two pictures at the pixels `wanted` picks (a's coordinates): the largest channel difference, the count of pixels
 * that differ, the first of them. b's pixel (x + dx, y + dy) is compared with a's (x, y); both must be in their pictures.
 */
export function compare(a: Shot, b: Shot, dx = 0, dy = 0, wanted: (x: number, y: number) => boolean = () => true): Delta {
  let maxDelta = 0;
  let differing = 0;
  let first = "";

  for (let y = Math.max(0, -dy); y < Math.min(a.height, b.height - dy); y += 1) {
    for (let x = Math.max(0, -dx); x < Math.min(a.width, b.width - dx); x += 1) {
      const worst = wanted(x, y) ? pixelDelta(a, (y * a.width + x) * 4, b, ((y + dy) * b.width + (x + dx)) * 4) : 0;

      if (worst === 0) continue;
      differing += 1;
      maxDelta = Math.max(maxDelta, worst);
      first = first === "" ? "(" + String(x + dx) + ", " + String(y + dy) + ")" : first;
    }
  }

  return { maxDelta, differing, first };
}

/** The pixels of `area` in a, against the same pixels moved by (dx, dy) in b. */
export function compareMoved(a: Shot, b: Shot, area: Rect, dx: number, dy: number): Delta {
  return compare(a, b, dx, dy, (x, y) => inside(area, x, y));
}

/** The pixels outside every one of `holes`: the same in both pictures. */
export function compareOutside(a: Shot, b: Shot, holes: readonly Rect[]): Delta {
  return compare(a, b, 0, 0, (x, y) => !holes.some((hole) => inside(hole, x, y)));
}

export function describeDelta(delta: Delta): string {
  return "max channel delta " + String(delta.maxDelta) + ", " + String(delta.differing) + " pixels differ, the first at " + delta.first;
}
