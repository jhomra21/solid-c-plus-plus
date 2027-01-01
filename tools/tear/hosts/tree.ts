import { readFileSync } from "node:fs";
import { join } from "node:path";

import { BACKENDS } from "../../e2e/js.ts";
import { resolveSpec } from "../gen/edits.ts";
import { genAppBundle } from "./bundle.ts";
import { nextEdit, openNative } from "./native.ts";
import { CHECKS, PIXEL_VIEWPORT } from "./pixels.ts";

import type { AppSpec } from "../gen/spec.ts";

export type Frame = { readonly tree: string; readonly scene: Uint8Array };

/**
 * The tree dump and the scene file of one frame, after all the app's edits, from one scx-app child. The snap does not cull: an
 * instance left out by culling would read as one paint forgot.
 */
export async function drawTree(spec: AppSpec, scale: number): Promise<Frame> {
  const backend = BACKENDS[0];

  if (backend === undefined) throw new Error("no backend");
  const host = await openNative(backend, await genAppBundle(), spec, { size: PIXEL_VIEWPORT, scale, env: CHECKS });

  try {
    for (let step = 0; step < resolveSpec(spec).resolved.edits.length; step += 1) await nextEdit(host);
    const file = join(host.directory, "scene.bin");
    const { kept, damage } = await host.snap({ cold: true, cull: false, scene: file });
    const tree = await host.tree();
    const { errors } = await host.state();

    if (kept || damage === "incremental") throw new Error(`the cold snapshot did not paint everything (${damage}, kept ${kept})`);

    if (errors > 0) throw new Error(`the app reported ${errors} error(s)`);

    return { tree, scene: new Uint8Array(readFileSync(file)) };
  } finally {
    await host.close();
  }
}
