import { installedHost, scratchView } from "./host.ts";
import { commitPending } from "./renderer.ts";
import type { Host } from "./host.ts";
import type { SceneNode } from "./shadow-tree.ts";

/** A node's rectangle in window coordinates, in logical points. */
export type Rect = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };

/**
 * Where the engine put a node as of the last applied batch. It goes through the host's measure(),
 * which writes four doubles into the shared scratch array, so no allocation crosses the bridge.
 * Undefined when the node is not in the engine's tree (not committed yet, or destroyed).
 */
export function measure(node: SceneNode, host: Host | undefined = installedHost()): Rect | undefined {
  if (host === undefined || node.kind === "marker") return undefined;
  commitPending();

  if (host.measure(node.id) === 0) return undefined;
  const scratch = scratchView(host.buffers());

  return { x: scratch[0] ?? 0, y: scratch[1] ?? 0, width: scratch[2] ?? 0, height: scratch[3] ?? 0 };
}
