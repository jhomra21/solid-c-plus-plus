import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { expect } from "bun:test";

import { comparePictures } from "../ref/compare.ts";
import { loadPng } from "./examples.ts";

import type { Histogram } from "../ref/compare.ts";
import type { Image } from "./png.ts";

/**
 * The one way every golden picture is checked (D-57 Q5). A golden is made by the hardware adapter on one machine and must pass on
 * another: a pixel differs when a channel is off by more than LEVELS (rounding, and the GPUs' different antialiasing), and at most
 * SHARE of the pixels may differ. WARP is checked against the same picture. Two runs on one machine are byte for byte the same
 * (expectIdentical), which is a stricter check that tolerance cannot hide.
 */

/** A pixel differs when a channel is off by more than this many levels. */
export const LEVELS = 2;

/** At most this share of the pixels may differ (half a percent). */
export const SHARE = 0.005;

export type GoldenDiff = { readonly differing: number; readonly share: number; readonly worst: number; readonly worstAt: string; /** Pixels at 0, 1, 2 and more levels (D-64's measurement reads this). */ readonly histogram: Histogram };

export function compareToGolden(actual: Image, golden: Image): GoldenDiff {
  if (actual.width !== golden.width || actual.height !== golden.height) throw new Error(`image sizes differ: ${actual.width}x${actual.height} vs ${golden.width}x${golden.height}`);
  const { over, maxDelta, worstAt, histogram } = comparePictures(golden, actual, LEVELS);
  const at = worstAt === undefined ? "" : `(${worstAt.x}, ${worstAt.y})`;

  return { differing: over, share: over / (actual.width * actual.height), worst: maxDelta, worstAt: at, histogram };
}

/** SCX_UPDATE_GOLDENS=1 rewrites the goldens from the run that is allowed to (the hardware adapter): review the diff before you commit it. */
export function updatingGoldens(): boolean {
  return Bun.env["SCX_UPDATE_GOLDENS"] === "1";
}

/** The golden's file name for a scene at a scale: <scene>-x<scale>.png. */
export function goldenName(scene: string, scale: number): string {
  return `${scene.replaceAll("@", "-at-")}-x${String(scale)}.png`;
}

/**
 * Checks the picture at `actualPath` against the golden at `goldenPath`. `mayUpdate` is true for the run that writes goldens when
 * SCX_UPDATE_GOLDENS=1. Returns the difference, so a test can put it in its artifact.
 */
export function expectGolden(actualPath: string, goldenPath: string, mayUpdate: boolean, label: string): GoldenDiff {
  if (updatingGoldens() && mayUpdate) {
    // Said before the file is replaced, so an update cannot hide a change.
    if (existsSync(goldenPath)) {
      const old = compareToGolden(loadPng(actualPath), loadPng(goldenPath));

      if (old.worst > 0) console.log(`[golden rewritten] ${goldenPath}: worst delta ${old.worst} at ${old.worstAt}, pixels at 0, 1, 2, more: ${old.histogram.join(", ")}`);
    }

    mkdirSync(dirname(goldenPath), { recursive: true });
    copyFileSync(actualPath, goldenPath);
  }

  expect(existsSync(goldenPath), `${goldenPath} is missing; run with SCX_UPDATE_GOLDENS=1 and review it`).toBe(true);
  const diff = compareToGolden(loadPng(actualPath), loadPng(goldenPath));

  expect(diff.share, `${label} differs from ${goldenPath} in ${diff.differing} pixels, worst channel ${diff.worst} (limit: more than ${LEVELS} levels in ${SHARE * 100}% of the pixels)`).toBeLessThanOrEqual(SHARE);

  return diff;
}

/** The same bytes: what two runs on one machine must give. */
export function expectIdentical(pathA: string, pathB: string, label: string): void {
  expect(Buffer.compare(readFileSync(pathA), readFileSync(pathB)), `${label}: two runs differ`).toBe(0);
}

export function writeReport(path: string, report: Readonly<Record<string, GoldenDiff>>): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(report, null, 2) + "\n");
}
