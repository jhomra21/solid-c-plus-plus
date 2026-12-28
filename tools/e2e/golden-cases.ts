import { join } from "node:path";

import { goldenName } from "./golden.ts";

/** Every checked-in golden picture and the run that draws it, for the golden tests and the cap measurement (tools/ref/measure.ts). */

export type GoldenCase = { readonly executable: string; readonly directory: string; readonly scene: string | undefined; readonly scale: number };

const SCALES = [1, 2] as const;

export const PAINT_SCALES = SCALES;

export const PAINT_SCENES = ["border", "radius", "gradient", "shadow", "opacity", "combined", "edges", "alpha", "clip", "clip-nested", "clip-transform", "transform"] as const;

export const CASES: readonly GoldenCase[] = [
  ...SCALES.flatMap((scale) => ["off", "on"].map((scene) => ({ executable: "scx-hello", directory: "hello", scene, scale }))),
  ...["text", "text@2", "reorder-keyed@2", "covered", "retype@2"].map((scene) => ({ executable: "scx-reconcile-lab", directory: "reconcile-lab", scene, scale: 1 })),
  { executable: "scx-reconcile-lab", directory: "reconcile-lab", scene: "text@2", scale: 2 },
  { executable: "scx-bench-static", directory: "bench-static", scene: undefined, scale: 1 },
];

export const PAINT_CASES: readonly GoldenCase[] = PAINT_SCENES.flatMap((scene) => PAINT_SCALES.map((scale) => ({ executable: "scx-paint-lab", directory: "paint-lab", scene, scale })));

export function goldenPath(entry: GoldenCase): string {
  return join("tools", "e2e", "fixtures", entry.directory, goldenName(entry.scene ?? "scene", entry.scale));
}

export function snapArguments(entry: GoldenCase, png: string): string[] {
  const scene = entry.scene === undefined ? [] : ["--scene", entry.scene];

  return [...scene, "--scale", String(entry.scale), "--snap", png];
}
