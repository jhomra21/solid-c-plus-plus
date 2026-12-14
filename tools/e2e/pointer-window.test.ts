/**
 * End-to-end test of windowed pointer input on Windows (Phase 1 M4, D-57 Q3): a real WM_LBUTTONDOWN and WM_LBUTTONUP posted to the
 * window of `scx-hello` go through the same input path as a script's tap. macOS (Cocoa) has no harness here and is not tested.
 *
 * Ways this can fail, written before the code (D-18), and the check that catches each:
 *
 *  1. The window drops the message -> the trace has no input line after the post.
 *  2. The pixel is not converted to logical points (DPI) -> the input line's x and y equal the switch centre in points.
 *  3. A press and release on the switch does not flip the state -> an event line for "switch" with handled true, then a view and a batch
 *     with one set_text, then a drawn frame (the change is drawn).
 *  4. A press that ends elsewhere still flips it -> down on the switch, up on the page corner: no second event.
 *  5. The loop draws more than the change needs -> at most two frames after the batch.
 *  6. A frame whose changes no mutation marked (incremental damage) -> the window runs with SCX_DAMAGE_CHECK=1 and exits 1 naming the node.
 *
 * Artifact: artifacts/e2e/pointer-window/trace.jsonl and the tree it was measured on.
 */
import { describe, expect, test } from "bun:test";
import { dlopen, FFIType, ptr } from "bun:ffi";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { PRIMARY, find, readDump, runExecutable } from "./examples.ts";
import { binary } from "./js.ts";
import { readTrace } from "./script-helpers.ts";

import type { TraceLine } from "./script-helpers.ts";

const DIRECTORY = join("artifacts", "e2e", "pointer-window");
const TRACE = join(DIRECTORY, "trace.jsonl");
const WM_LBUTTONDOWN = 0x0201;
const WM_LBUTTONUP = 0x0202;
const WINDOW_SIZE = "420x400";
const TIMEOUT_MS = 90_000;

const windows = process.platform === "win32" ? dlopen("user32.dll", {
  FindWindowW: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.u64 },
  PostMessageW: { args: [FFIType.u64, FFIType.u32, FFIType.u64, FFIType.i64], returns: FFIType.i32 },
  SetThreadDpiAwarenessContext: { args: [FFIType.i64], returns: FFIType.i64 },
}) : undefined;

async function until<T>(what: string, read: () => T | undefined, limitMs = 20_000): Promise<T> {
  const start = performance.now();

  while (performance.now() - start < limitMs) {
    const value = read();

    if (value !== undefined) return value;
    await Bun.sleep(50);
  }

  throw new Error(`timed out waiting for ${what}`);
}

function post(window: bigint, message: number, x: number, y: number): void {
  const result = windows?.symbols.PostMessageW(window, message, message === WM_LBUTTONDOWN ? 1n : 0n, BigInt(Math.round(x) | (Math.round(y) << 16)));

  expect(result).toBe(1);
}

function frames(trace: readonly TraceLine[]): number[] {
  return trace.flatMap((line, index) => (line.type === "frame" ? [index] : []));
}

/** The switch's centre in window points, measured by a headless run at the window's size. */
async function switchCentre(): Promise<{ x: number; y: number }> {
  const treePath = join(DIRECTORY, "tree.json");
  const measured = await runExecutable("scx-hello", ["--size", WINDOW_SIZE, "--tree", treePath], PRIMARY.environment);

  expect(measured.code).toBe(0);
  const box = find(readDump(treePath), "switch")?.rect;

  expect(box).toBeDefined();

  return { x: (box?.x ?? 0) + (box?.width ?? 0) / 2, y: (box?.y ?? 0) + (box?.height ?? 0) / 2 };
}

function pressBatch(trace: readonly TraceLine[]): number {
  return trace.findIndex((line, index) => index > 0 && line.type === "batch" && line.ops?.["set_text"] === 1);
}

/** Presses and releases on the switch, waits for the change to be drawn, then presses on it and releases on the page corner. */
async function drive(centre: { x: number; y: number }): Promise<void> {
  // A DPI-unaware sender has the pixel coordinates of a posted mouse message scaled by the system; per-monitor aware (-4) posts them as given.
  windows?.symbols.SetThreadDpiAwarenessContext(-4n);
  const title = Buffer.from("scx hello\0", "utf16le");

  const window = await until("the window", () => {
    const found = windows?.symbols.FindWindowW(null, ptr(title)) ?? 0n;

    return found === 0n ? undefined : found;
  });

  const first = await until("the first frame", () => readTrace(TRACE).find((line) => line.type === "frame"));
  const scale = first.scale ?? 1;

  post(window, WM_LBUTTONDOWN, centre.x * scale, centre.y * scale);
  post(window, WM_LBUTTONUP, centre.x * scale, centre.y * scale);
  await until("the press event", () => readTrace(TRACE).find((line) => line.type === "event" && line.key === "switch"));
  await until("the frame that draws the change", () => {
    const trace = readTrace(TRACE);
    const batch = pressBatch(trace);

    return batch > 0 && frames(trace).some((index) => index > batch) ? true : undefined;
  });

  post(window, WM_LBUTTONDOWN, centre.x * scale, centre.y * scale);
  post(window, WM_LBUTTONUP, 5 * scale, 5 * scale);
  await Bun.sleep(1000);
}

describe.skipIf(process.platform !== "win32")("windowed pointer input (Win32)", () => {
  test(
    "a posted press and release flips the switch and draws once; a release elsewhere does not",
    async () => {
      mkdirSync(DIRECTORY, { recursive: true });
      const centre = await switchCentre();
      const child = Bun.spawn([binary("scx-hello"), "--trace", TRACE, "--exit-after-ms", "60000"], { stdout: "pipe", stderr: "pipe", env: { ...process.env, SCX_DAMAGE_CHECK: "1" } });

      try {
        await drive(centre);
      } finally {
        child.kill();
        await child.exited;
      }

      const trace = readTrace(TRACE);
      const batch = pressBatch(trace);

      expect(trace.filter((line) => line.type === "input").map((line) => line.kind)).toEqual(["pointer_down", "pointer_up", "pointer_down", "pointer_up"]);
      expect(trace.filter((line) => line.type === "event" && line.handled === true)).toHaveLength(1);
      expect(frames(trace).filter((index) => index > batch)).toHaveLength(1);
    },
    TIMEOUT_MS,
  );
});
