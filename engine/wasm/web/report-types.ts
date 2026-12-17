import type { AppName } from "./apps.ts";

/** What the page hands to the measurement harness and the E2E test. They are plain data, so Bun reads them without the page's DOM code. */

export type DeviceInfo = {
  readonly vendor: string;
  readonly architecture: string;
  readonly device: string;
  readonly description: string;
  readonly fallback: boolean;
  /** True for a software renderer such as SwiftShader: its timings must never be reported as hardware. */
  readonly software: boolean;
};

export type BootInfo = {
  readonly app: AppName;
  readonly device: DeviceInfo | undefined;
  readonly adapterLine: string;
  readonly scale: number;
  readonly devicePixelRatio: number;
  readonly canvas: { readonly width: number; readonly height: number };
  readonly logical: { readonly width: number; readonly height: number };
  readonly protocol: number;
  readonly userAgent: string;
  readonly memoryBytes: number;
};

export type BenchResult = {
  readonly work: readonly number[];
  readonly frame: readonly number[];
  readonly js: readonly number[];
  readonly apply: readonly number[];
  readonly layout: readonly number[];
  readonly paint: readonly number[];
  readonly acquire: readonly number[];
  readonly record: readonly number[];
  readonly submit: readonly number[];
  readonly visited: number;
  readonly culled: number;
  readonly emitted: number;
  readonly glyphs: number;
  readonly hiddenFrames: number;
  readonly refusals: string;
  readonly gpuError: string;
  readonly memoryBytesBefore: number;
  readonly memoryBytesAfter: number;
  readonly timer: TimerInfo;
};

export type TimerInfo = {
  /** The smallest step performance.now() takes, in milliseconds, over many calls. */
  readonly resolutionMs: number;
  readonly crossOriginIsolated: boolean;
};

/** The tree and the frame the engine drew, read from its own render target as base64 RGBA8 (never through the canvas: see README [canvas-readback]). */
export type Snapshot = { readonly tree: string; readonly rgba: string; readonly width: number; readonly height: number };

export type Growth = { readonly before: number; readonly after: number };

/** What a tap on a keyed element did: where, how many records it made, whether JS ran, what is there now. */
export type TapResult = {
  readonly x: number;
  readonly y: number;
  readonly records: number;
  readonly dispatched: boolean;
  readonly hit: number;
  /** The first problem a dispatch had, or "". */
  readonly error: string;
};
