import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { expect } from "bun:test";

import { keyName, readAdapter } from "../ref/adapter.ts";
import { capFor } from "../ref/caps.ts";
import { comparePictures } from "../ref/compare.ts";
import { loadPng, runExecutable } from "./examples.ts";

import type { Adapter } from "../ref/adapter.ts";
import type { Comparison, Histogram } from "../ref/compare.ts";
import type { Run } from "./examples.ts";
import type { Image } from "./png.ts";

/**
 * The one way every golden picture is checked (D-57 Q5, D-64). A golden is made by the hardware adapter on one machine and must
 * pass on another: no pixel may be further from it than the cap tools/ref/caps.json has for the adapter that drew the picture, or
 * than the ceiling when it has no row. There is no share of pixels that may differ. Two runs on one machine are byte for byte the
 * same (expectIdentical), a stricter check that a cap cannot hide.
 */

export type GoldenDiff = {
  readonly adapter: string;
  readonly cap: number;
  /** Pixels further off than the cap. */
  readonly over: number;
  readonly worst: number;
  readonly worstAt: string;
  /** Pixels at 0, 1, 2 and more levels. */
  readonly histogram: Histogram;
};

/** A picture and the adapter that the run which wrote it reported. */
export type Drawn = { readonly picture: string; readonly adapter: Adapter };

/**
 * Runs an executable whose `args` write `picture`, and reads the adapter key of this very run: the shader cache directory is new
 * and belongs to this run alone, so no other run's key.txt can be read or raced on.
 */
export async function runForGolden(executable: string, args: readonly string[], picture: string, environment: Readonly<Record<string, string>>): Promise<Drawn & { readonly run: Run }> {
  const cache = mkdtempSync(join(tmpdir(), "scx-golden-"));

  try {
    rmSync(picture, { force: true });
    const run = await runExecutable(executable, args, { ...environment, SCX_CACHE_DIR: cache, SCX_SHADER_CACHE: "" });

    expect(run.code, run.stderr).toBe(0);
    expect(run.stderr.toLowerCase(), run.stderr).not.toContain("gpu error");

    return { picture, adapter: readAdapter(run.stderr, cache), run };
  } finally {
    rmSync(cache, { recursive: true, force: true });
  }
}

function assertSameSize(actual: Image, golden: Image, label: string): void {
  if (actual.width !== golden.width || actual.height !== golden.height) throw new Error(`${label}: image sizes differ: ${actual.width}x${actual.height} vs ${golden.width}x${golden.height}`);
}

function position(at: Comparison["worstAt"]): string {
  return at === undefined ? "" : `(${at.x}, ${at.y})`;
}

/** Compares under the adapter's cap, and says so when no row names the adapter. `label` names the picture and what it is held to. */
export function compareWithCap(actual: Image, golden: Image, adapter: Adapter, label: string): GoldenDiff {
  assertSameSize(actual, golden, label);
  const { cap, measured } = capFor(adapter.key);
  const key = keyName(adapter.key);

  if (!measured) console.log(`[golden] no cap row for ${key} (${adapter.name}); ${label} is held to the ceiling ${cap}`);
  const { over, maxDelta, worstAt, histogram } = comparePictures(golden, actual, cap);

  return { adapter: `${key} (${adapter.name})`, cap, over, worst: maxDelta, worstAt: position(worstAt), histogram };
}

export function expectWithinCap(diff: GoldenDiff, label: string): void {
  expect(diff.over, `${label}: ${diff.over} pixels over the cap ${diff.cap} of ${diff.adapter}; worst delta ${diff.worst} at ${diff.worstAt}`).toBe(0);
}

/** SCX_UPDATE_GOLDENS=1 rewrites the goldens from the run that is allowed to (the hardware adapter): review the diff before you commit it. */
export function updatingGoldens(): boolean {
  return Bun.env["SCX_UPDATE_GOLDENS"] === "1";
}

/** The golden's file name for a scene at a scale: <scene>-x<scale>.png. */
export function goldenName(scene: string, scale: number): string {
  return `${scene.replaceAll("@", "-at-")}-x${String(scale)}.png`;
}

function rewriteGolden({ picture, adapter }: Drawn, goldenPath: string): void {
  // Judged by the run's own key: the hardware scenario of a machine with no GPU is WARP.
  if (adapter.key.kind === "software") throw new Error(`${goldenPath} is not written from a software adapter, ${keyName(adapter.key)} (${adapter.name}); update on the hardware adapter`);

  // Said before the file is replaced, so an update cannot hide a change.
  if (existsSync(goldenPath)) {
    const actual = loadPng(picture);
    const golden = loadPng(goldenPath);

    assertSameSize(actual, golden, goldenPath);
    const old = comparePictures(golden, actual, 0);

    console.log(`[golden rewritten] ${goldenPath}: worst delta ${old.maxDelta} at ${position(old.worstAt)}, pixels at 0, 1, 2, more: ${old.histogram.join(", ")}`);
  }

  mkdirSync(dirname(goldenPath), { recursive: true });
  copyFileSync(picture, goldenPath);
}

/**
 * Checks a drawn picture against the golden at `goldenPath`. `mayUpdate` is true for the run that writes goldens when
 * SCX_UPDATE_GOLDENS=1. Returns the difference, so a test can put it in its artifact.
 */
export function expectGolden(drawn: Drawn, goldenPath: string, mayUpdate: boolean, label: string): GoldenDiff {
  if (updatingGoldens() && mayUpdate) rewriteGolden(drawn, goldenPath);

  expect(existsSync(goldenPath), `${goldenPath} is missing; run with SCX_UPDATE_GOLDENS=1 and review it`).toBe(true);
  const named = `${label} against ${goldenPath}`;
  const diff = compareWithCap(loadPng(drawn.picture), loadPng(goldenPath), drawn.adapter, named);

  expectWithinCap(diff, named);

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
