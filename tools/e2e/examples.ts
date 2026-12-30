import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

import { decodePng } from "./png.ts";
import { binary } from "./js.ts";

import type { Backend } from "./js.ts";

import type { Image } from "./png.ts";

/** Helpers shared by the cards-solid and hello-solid E2E tests: run an example, compare images and trees. */

export type Run = { readonly code: number; readonly stdout: string; readonly stderr: string };

export type Scenario = { readonly label: string; readonly slug: string; readonly environment: Readonly<Record<string, string>> };

const HARDWARE: Scenario = { label: "hardware adapter", slug: "hardware", environment: {} };
const WARP: Scenario = { label: "WARP adapter", slug: "warp", environment: { SCX_GPU_ADAPTER: "warp" } };

/** macOS has no software adapter, so WARP runs on Windows only. */
export const SCENARIOS: readonly Scenario[] = process.platform === "darwin" ? [HARDWARE] : [HARDWARE, WARP];

/** The scenario the failure cases run on: the hardware adapter, whichever platform this is. */
export const PRIMARY: Scenario = HARDWARE;

export const PLATFORM = process.platform === "darwin" ? "mac" : "win";

/**
 * Runs an executable with the damage checking mode on (SCX_DAMAGE_CHECK=1, plans/phase-1-m5-incremental-damage.md section 4.6), so every
 * C++ suite also fails on a change that no mutation marked. A timed run passes SCX_DAMAGE_CHECK: "0" in `environment`.
 */
export async function runExecutable(
  name: string,
  args: readonly string[],
  environment: Readonly<Record<string, string>> = {},
  timeoutMs = 55_000,
  backend?: Backend,
): Promise<Run> {
  const child = Bun.spawn([binary(name, backend), ...args], { stdout: "pipe", stderr: "pipe", env: { ...process.env, SCX_DAMAGE_CHECK: "1", ...environment } });
  const timer = setTimeout(() => child.kill(), timeoutMs);
  const [stdout, stderr, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);

  clearTimeout(timer);

  return { code, stdout, stderr };
}

export function ensureDirectory(directory: string): void {
  mkdirSync(directory, { recursive: true });
}

export function loadPng(path: string): Image {
  return decodePng(Buffer.from(readFileSync(path)));
}

export function adapterLine(stderr: string): string {
  return stderr.split(/\r?\n/u).find((line) => line.includes("adapter ")) ?? "(no adapter line)";
}

export type PixelDiff = {
  /** Bytes (of 4 per pixel) that differ. */
  readonly bytes: number;
  readonly pixels: number;
  /** The box, in pixels, around every pixel that differs; undefined when there is none. */
  readonly box: { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number } | undefined;
};

export function comparePixels(a: Image, b: Image): PixelDiff {
  if (a.width !== b.width || a.height !== b.height) throw new Error(`image sizes differ: ${a.width}x${a.height} vs ${b.width}x${b.height}`);
  let bytes = 0;
  let pixels = 0;
  let left = Infinity;
  let top = Infinity;
  let right = -1;
  let bottom = -1;

  for (let y = 0; y < a.height; y += 1) {
    for (let x = 0; x < a.width; x += 1) {
      const offset = (y * a.width + x) * 4;
      let differs = false;

      for (let channel = 0; channel < 4; channel += 1) {
        if (a.rgba[offset + channel] !== b.rgba[offset + channel]) {
          bytes += 1;
          differs = true;
        }
      }

      if (differs) {
        pixels += 1;
        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x);
        bottom = Math.max(bottom, y);
      }
    }
  }

  return { bytes, pixels, box: pixels === 0 ? undefined : { left, top, right, bottom } };
}

export type Dump = {
  readonly id: number;
  readonly type: string;
  readonly key?: string | null;
  readonly text?: string;
  readonly rect?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly props?: Record<string, number | string>;
  readonly children?: readonly Dump[];
};

export function readDump(path: string): Dump {
  // SAFETY: the file was written by an scx example's --tree, which is tree::dump_json.
  return JSON.parse(readFileSync(path, "utf8")) as Dump;
}

export function readText(path: string): string {
  return readFileSync(path, "utf8");
}

/**
 * The dump with every node id removed. A C++ scene builder and a Solid app create the same nodes in
 * a different order (the builder makes a node's children before it inserts them; Solid's compiled
 * templates create an element, then its children), so the same tree has different ids. Everything
 * else (types, keys, props, rects, text, order) is compared.
 */
export function withoutIds(dump: string): string {
  return dump.replaceAll(/"id": \d+, /gu, "");
}

export function flatten(node: Dump): Dump[] {
  return [node, ...(node.children ?? []).flatMap(flatten)];
}

export function find(node: Dump, key: string): Dump | undefined {
  return flatten(node).find((entry) => entry.key === key);
}

/** The nodes, by tree position, whose own fields (rect, props, text, key, type) differ between two dumps of one shape. */
export function changedNodes(before: Dump, after: Dump): string[] {
  const left = flatten(before);
  const right = flatten(after);

  if (left.length !== right.length) throw new Error(`the trees have ${left.length} and ${right.length} nodes`);

  return left.flatMap((node, index) => {
    const other = right[index];
    const own = (entry: Dump | undefined): string => JSON.stringify({ type: entry?.type, key: entry?.key, text: entry?.text, rect: entry?.rect, props: entry?.props });

    return own(node) === own(other) ? [] : [`${node.type}${node.key === null || node.key === undefined ? "" : `:${node.key}`}#${index}`];
  });
}

export function directoryOf(path: string): string {
  return dirname(path);
}

/** Whether CPU and wall-time limits are checked here (D-65). GitHub sets CI=true: there the measured values are printed, and the counts gate. */
export const TIME_GATED = Bun.env["CI"] !== "true";

/** The counts a windowed run prints when --exit-after-ms ends it (windowed_run.cc). */
export type LoopStats = {
  readonly frames: number;
  /** Drawn frames after the first that something invalidated, whatever OS event shared them. */
  readonly appFrames: number;
  readonly resized: number;
  readonly exposed: number;
  /** Returns from the OS wait, for a message or a deadline. Not gated: other programs send windows messages. */
  readonly wakes: number;
  /** Waits that ran to their limit, so wakes the app asked for: a timer, the exit, a poll. */
  readonly timedWakes: number;
  /** Turns on which a deadline had passed: a timer, the dev poll, the exit. */
  readonly deadlines: number;
  readonly jsEntries: number;
};

export function loopStats(stdout: string): LoopStats {
  const line = stdout.split(/\r?\n/u).find((entry) => entry.startsWith('{"type":"stats"'));

  if (line === undefined) throw new Error(`the run printed no stats line: ${stdout.slice(-400)}`);

  // The line starts with "{", so this is an object. Any member may be missing or not a number: count() looks before it is used.
  const parsed: Partial<LoopStats> = JSON.parse(line);

  // A member that is missing would make every comparison of the count rows false, so they would pass.
  const count = (member: keyof LoopStats): number => {
    const value = parsed[member];

    if (!Number.isInteger(value)) throw new Error(`the stats line has no whole number "${member}": ${line}`);

    return Number(value);
  };

  return {
    frames: count("frames"),
    appFrames: count("appFrames"),
    resized: count("resized"),
    exposed: count("exposed"),
    wakes: count("wakes"),
    timedWakes: count("timedWakes"),
    deadlines: count("deadlines"),
    jsEntries: count("jsEntries"),
  };
}

/** A finished run of a windowed host: its CPU time and its counts. */
export type IdleRun = { readonly cpuMs: number; readonly stats: LoopStats };

export async function idleRun(executable: string, args: readonly string[]): Promise<IdleRun> {
  const child = Bun.spawn([executable, ...args], { stdout: "pipe", stderr: "pipe", env: { ...process.env, SCX_DAMAGE_CHECK: "0" } });
  const [stdout] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);
  const usage = child.resourceUsage();

  return { cpuMs: usage === undefined ? 0 : Number(usage.cpuTime.user + usage.cpuTime.system) / 1000, stats: loopStats(stdout) };
}

/** The count rows of an idle window (D-65): a long run adds no deadline, no wake of the app's own, no JS entry and no frame the app asked for. */
export function idleCountProblems(short: LoopStats, long: LoopStats): readonly string[] {
  const problems: string[] = [];

  if (long.deadlines !== short.deadlines) problems.push(`deadlines ${short.deadlines} then ${long.deadlines}`);

  if (long.jsEntries !== short.jsEntries) problems.push(`JS entries ${short.jsEntries} then ${long.jsEntries}`);

  if (long.appFrames > short.appFrames) problems.push(`app frames ${short.appFrames} then ${long.appFrames}`);

  // The total is not compared between the runs: the OS may give an expose a frame of its own or let it share one
  // (tools/tear/README.md, timing rows C8).
  const accounted = 1 + long.resized + long.exposed + long.appFrames;

  if (long.frames > accounted) problems.push(`${long.frames} frames with ${accounted} accounted for`);

  // An expose that the loop slept on is handled on the exit turn and never drawn (timing rows C10).
  if (long.exposed > 0 && long.frames < 2) problems.push(`${long.exposed} exposes and no frame after the first`);

  // A wait that runs to its limit ends at a deadline, so more of them than deadlines is a poll. Windows may end a wait a little
  // early, which leaves a deadline with none, so the two runs are not compared with each other.
  if (long.timedWakes > long.deadlines) problems.push(`timed wakes ${long.timedWakes} for ${long.deadlines} deadlines`);

  return problems;
}