import { availableParallelism } from "node:os";

/** D-69: a developer machine runs other work too, so at most 8 processes and no more than half of the cores there. CI uses them all. */
export function processLimit(): number {
  const cores = availableParallelism();

  return Bun.env["CI"] === "true" ? cores : Math.max(1, Math.min(8, Math.floor(cores / 2)));
}
