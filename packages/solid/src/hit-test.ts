import { installedHost } from "./host.ts";
import type { Host } from "./host.ts";
import { commitPending } from "./renderer.ts";

/**
 * The id of the topmost node at a point in window logical points, or undefined when none is there.
 * It applies what is committed and lays out first, so it sees the app's own writes. The id is the
 * engine's, generation included (SceneNode.id).
 */
export function hitTest(x: number, y: number, host: Host | undefined = installedHost()): number | undefined {
  if (host === undefined) return undefined;
  commitPending();
  const id = host.hitTest(x, y);

  return id === 0 ? undefined : id;
}
