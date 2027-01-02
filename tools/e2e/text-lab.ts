/**
 * Runs scx-text-lab-cli (engine/text-lab-cli/README.md) for the text layout tests, natively or built for WebAssembly. Set
 * SCX_TEXT_TARGET=wasm to run every case on the WebAssembly build.
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { binary, DEFAULT_BACKEND } from "./js.ts";

export type Target = "native" | "wasm";

export const TARGET: Target = Bun.env["SCX_TEXT_TARGET"] === "wasm" ? "wasm" : "native";

const ARTIFACT_DIR = join("artifacts", "e2e", "text-layout");
const WASM_MODULE = join("build", "wasm-release", "bin", "scx-text-lab-cli.js");

const harfbuzz = (target: Target, ...path: readonly string[]): string => join("build", target === "wasm" ? "wasm-release" : DEFAULT_BACKEND.preset, "_deps", "scx_harfbuzz-src", "test", ...path);

/** The fonts the tests use, for a build that made `target`: all but Inter are fonts of HarfBuzz's own tests. They come with its pinned
 * source, so they are the same bytes everywhere and need no download. */
export const fontsOf = (target: Target) => ({
  inter: join("assets", "fonts", "Inter-Regular.ttf"),
  interSemiBold: join("assets", "fonts", "Inter-SemiBold.ttf"),
  /** Has U+0325, which Inter does not. */
  notoBold: harfbuzz(target, "api", "fonts", "NotoSans-Bold.ttf"),
  /** Latin and Hebrew. */
  tinos: harfbuzz(target, "subset", "data", "fonts", "Tinos-Italic.ttf"),
  /** Latin and Arabic. */
  amiri: harfbuzz(target, "subset", "data", "fonts", "Amiri-Regular.ttf"),
  /** Latin with no U+2026. */
  molengo: harfbuzz(target, "subset", "data", "fonts", "Molengo-Regular.ttf"),
  /** Every code point, each with a glyph that has no width. */
  blank: harfbuzz(target, "subset", "data", "fonts", "AdobeBlank-Regular.ttf"),
  /** A color glyph for U+1F3F4. */
  emoji: harfbuzz(target, "shape", "data", "in-house", "fonts", "53374c7ca3657be37efde7ed02ae34229a56ae1f.ttf"),
  /** Color glyphs for "2" among others. */
  emojiDigits: harfbuzz(target, "api", "fonts", "TwemojiMozilla.subset.ttf"),
});

export const FONTS = fontsOf(TARGET);

/** x, y, width and height around the pen, then the same in the atlas. */
export type Glyph = readonly [number, number, number, number, number, number, number, number];

export type Line = {
  readonly start: number;
  readonly end: number;
  readonly x: number;
  readonly top: number;
  readonly baseline: number;
  readonly width: number;
  readonly runs: number;
  readonly rtl: boolean;
  readonly truncated: boolean;
  readonly glyphs: readonly Glyph[];
};

export type Layout = {
  readonly size: readonly [number, number];
  readonly ink: readonly [number, number, number, number];
  readonly truncated: boolean;
  readonly lineCount: number;
  readonly lines: readonly Line[];
  readonly allocations: readonly number[];
};

export type Stats = {
  readonly hits: number;
  readonly misses: number;
  readonly evictions: number;
  readonly atlasResets: number;
  readonly entries: number;
  readonly bytes: number;
  readonly budgetBytes: number;
  readonly atlasResetSinceFrame: boolean;
};

export type Style = {
  readonly size_units?: number;
  readonly weight?: number;
  readonly direction?: "auto" | "ltr" | "rtl";
  readonly width?: number;
  readonly line_height?: number;
  readonly break_size?: number;
  readonly break_width?: number;
  readonly max_lines?: number;
  readonly wrap?: "wrap" | "none";
  readonly align?: "start" | "end" | "left" | "right" | "center";
  readonly overflow?: "clip" | "ellipsis";
  readonly detail?: "size" | "lines" | "glyphs";
  readonly name?: string;
};

export type Pair = readonly [number, number];

export type Operation = Style & {
  readonly op: string;
  readonly text?: string;
  readonly value?: number;
  readonly points?: readonly Pair[];
  readonly ranges?: readonly Pair[];
};

/** Offset, affinity (UPSTREAM or DOWNSTREAM) and x. */
export type Stop = readonly [number, number, number];

/** x, y, width, height. */
export type Box = readonly [number, number, number, number];

export type Carets = Omit<Layout, "allocations"> & {
  /** One list for each line. */
  readonly stops: readonly (readonly Stop[])[];
  /** Offset and affinity, for each of `points`. */
  readonly hits: readonly Pair[];
  /** For each of `ranges`. */
  readonly selections: readonly (readonly Box[])[];
  /** For each offset up to two past the end: its line and the caret's box. */
  readonly upstream: readonly (readonly [number, number, number, number, number])[];
  readonly downstream: readonly (readonly [number, number, number, number, number])[];
};

export const UPSTREAM = 0;
export const DOWNSTREAM = 1;

export type Lab = {
  readonly fonts?: readonly string[];
  readonly args?: readonly string[];
  readonly target?: Target;
  /** False deletes the list of operations after a run that worked, for callers with thousands. */
  readonly keep?: boolean;
};

export type Run = { readonly code: number; readonly stdout: string; readonly stderr: string };

/** 16 pixels, in 26.6 units. */
export const SIZE = 1024;

let files = 0;

export function wasmIsBuilt(): boolean {
  return existsSync(WASM_MODULE);
}

export async function runLab(args: readonly string[], target: Target = TARGET): Promise<Run> {
  const command = target === "wasm" ? ["bun", WASM_MODULE, ...args] : [binary("scx-text-lab-cli"), ...args];
  // Only the native debug builds have planted bugs, and the other one refuses to run with one named.
  const env = target === "wasm" ? { ...Bun.env, SCX_PLANT_BUG: "" } : Bun.env;
  const child = Bun.spawn(command, { env, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);

  return { code, stdout, stderr };
}

/** The lines the tool prints for a list of operations, one for each. */
export async function rawLab(operations: readonly Operation[], lab: Lab = {}): Promise<string[]> {
  mkdirSync(ARTIFACT_DIR, { recursive: true });
  files += 1;
  const file = join(ARTIFACT_DIR, `ops-${process.pid}-${files}.json`);

  writeFileSync(file, JSON.stringify(operations));
  // A face of its own weight keeps the order of the list: the first is the nearest to the weight asked for.
  const fonts = (lab.fonts ?? [FONTS.inter]).flatMap((path, index) => ["--font", `${400 + index}:${path}`]);
  const result = await runLab([...fonts, "--ops", file, ...(lab.args ?? [])], lab.target);

  if (result.code !== 0) throw new Error(`scx-text-lab-cli exited with ${result.code}: ${result.stderr.slice(0, 4000)}`);
  const lines = result.stdout.split(/\r?\n/u).filter((line) => line !== "");

  if (lines.length !== operations.length) throw new Error(`${operations.length} operations gave ${lines.length} lines`);
  const failed = lines.find((line) => line.startsWith('{"error"'));

  if (failed !== undefined) throw new Error(failed);

  if (lab.keep === false) rmSync(file);

  return lines;
}

export const layoutOf = (text: string, style: Style = {}): Operation => ({ op: "layout", text, size_units: SIZE, ...style });

/** The results of operations that are all layouts. */
export async function layouts(operations: readonly Operation[], lab: Lab = {}): Promise<Layout[]> {
  // SAFETY: the tool prints one object of the Layout shape for each layout operation (engine/text-lab-cli/text_lab.cc).
  return (await rawLab(operations, lab)).map((line) => JSON.parse(line) as Layout);
}

export const caretsOf = (text: string, style: Style = {}, points: readonly Pair[] = [], ranges: readonly Pair[] = []): Operation => ({
  op: "carets",
  text,
  size_units: SIZE,
  points,
  ranges,
  ...style,
});

/** The results of operations that are all `carets`. */
export async function carets(operations: readonly Operation[], lab: Lab = {}): Promise<Carets[]> {
  // SAFETY: the tool prints one object of the Carets shape for each of them (engine/text-lab-cli/text_lab.cc).
  return (await rawLab(operations, lab)).map((line) => JSON.parse(line) as Carets);
}

export async function layoutText(text: string, style: Style = {}, lab: Lab = {}): Promise<Layout> {
  const [only] = await layouts([layoutOf(text, style)], lab);

  if (only === undefined) throw new Error("no layout");

  return only;
}

export function statsOf(line: string | undefined): Stats {
  // SAFETY: the tool prints one object of the Stats shape for each control operation (engine/text-lab-cli/text_lab.cc).
  return JSON.parse(line ?? "null") as Stats;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

export const bytesOf = (text: string): number => encoder.encode(text).length;

/** The text between two byte offsets. Throws when one is inside a code point. */
export function sliceBytes(text: string, start: number, end: number): string {
  return decoder.decode(encoder.encode(text).subarray(start, end));
}

/** The text of each line, hard break and trailing white space included. */
export const lineTexts = (text: string, layout: Layout): string[] => layout.lines.map((line) => sliceBytes(text, line.start, line.end));

/** The byte offsets of the grapheme clusters, by the JS engine's own segmenter. */
export function clusterStarts(text: string): Set<number> {
  const starts = new Set([0]);
  let at = 0;

  for (const { segment } of new Intl.Segmenter("en", { granularity: "grapheme" }).segment(text)) {
    at += bytesOf(segment);
    starts.add(at);
  }

  return starts;
}

/** Where glyphs are around the pen, without their place in the atlas, which depends on what was drawn before. */
export const outlinesOf = (layout: Layout): (readonly number[])[][] => layout.lines.map((line) => line.glyphs.map((glyph) => glyph.slice(0, 4)));
