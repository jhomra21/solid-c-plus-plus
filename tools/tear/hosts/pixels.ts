import { BACKENDS } from "../../e2e/js.ts";
import { resolveSpec } from "../gen/edits.ts";
import { genAppBundle } from "./bundle.ts";
import { nextEdit, openNative } from "./native.ts";

import type { AppSpec } from "../gen/spec.ts";
import type { Snap } from "./native.ts";

/**
 * What the pixel rules see of one app (tear T2): the JS app on scx-app with the checking modes on (SCX_DAMAGE_CHECK=1, SCX_BATCH=on:
 * rows [checking-mode-on] and [batch-forced]), its edits run one at a time. After the mount and after each edit the frame is drawn, kept
 * from the one before (the retained path); at the end it is drawn again with the kept frame forgotten (the whole path). The pixels
 * are read back from the offscreen render target and hashed in the engine (the `snap` step); the hash and the path that drew it are
 * what the rules read. The viewport is small (320 x 200): a case costs what its pixels cost.
 */

export const PIXEL_VIEWPORT = { width: 320, height: 200 } as const;

export const CHECKS = { SCX_DAMAGE_CHECK: "1", SCX_BATCH: "on" } as const;

export type Frames = {
  /** The frame after the mount, then after each edit, each kept from the one before (the first draws everything). */
  readonly kept: readonly Snap[];
  /** The last frame with the kept frame forgotten: the whole path. */
  readonly cold: Snap;
  /** The same, with culling off. */
  readonly noCull: Snap;
  /** Milliseconds spent in snapshots. */
  readonly snapMs: number;
};

export async function pixelFrames(spec: AppSpec): Promise<Frames> {
  const backend = BACKENDS[0];

  if (backend === undefined) throw new Error("no backend");
  const host = await openNative(backend, await genAppBundle(), spec, { size: PIXEL_VIEWPORT, env: CHECKS });
  const kept: Snap[] = [];
  let snapMs = 0;

  try {
    for (let step = 0; step <= resolveSpec(spec).resolved.edits.length; step += 1) {
      if (step > 0) await nextEdit(host);
      const started = performance.now();

      kept.push(await host.snap());
      snapMs += performance.now() - started;
    }

    // An app that threw draws what it had before: two equal pictures of it would say nothing.
    const { errors } = await host.state();

    if (errors > 0) throw new Error("the app reported " + String(errors) + " error(s): " + JSON.stringify(host.takeConsole().slice(0, 5)));
    const started = performance.now();
    const cold = await host.snap({ cold: true });
    const noCull = await host.snap({ cold: true, cull: false });

    snapMs += performance.now() - started;

    return { kept, cold, noCull, snapMs };
  } finally {
    await host.close();
  }
}
