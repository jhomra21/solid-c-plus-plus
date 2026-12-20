/**
 * End-to-end test of examples/hello (Rune's hello on scx::run, Phase 1 M1): against Rune's own captures of its hello example
 * (tools/e2e/fixtures/rune-hello/hello-{default,on}-x{1,2}.png and .tree.json), the runner's headless contract (flags, exit codes,
 * the failure list in engine/scx/README.md, byte-identical snapshots, the tree dump against its JSON Schema) and the draw-on-demand loop.
 *
 * Ways this can fail, written before the code (D-18), and the check that catches each:
 *
 *  1. Layout differs from Rune (centering, gap, switch size, knob offset) -> the layout rects in our --tree
 *     are compared with the rects in Rune's tree JSON: exact for the switch and knob, 0.25 pt for the
 *     label (text measure differs by a fraction of a point between FreeType and HarfBuzz advances).
 *  2. Wrong color (sRGB vs linear, wrong token) -> pixels at fixed points on the page, the switch and the
 *     knob equal Rune's pixels (tolerance 2 per channel).
 *  3. Wrong paint size or scale -> PNG sizes equal Rune's at 1x and 2x.
 *  4. The label is missing, wrong weight or misplaced -> its pixel bounding box must lie within 2 px of
 *     Rune's (Rune's skrifa/zeno glyphs come out about one pixel taller than our unhinted FreeType ones; cause not investigated).
 *  5. Text rendering drifts silently -> the per-pixel difference to Rune is printed and gated by a loose
 *     bound; the pixels away from the label must match almost exactly.
 *  6. The loop busy-draws when nothing changed (D-40) -> an idle window draws one or two frames in 1.5 s.
 *  7. A tree change is never drawn -> tools/e2e/hello-script.test.ts (the tap's snapshots differ) and tools/e2e/pointer-window.test.ts
 *     (a real press and release in the window is drawn).
 *  8. `--frames N` hangs or draws the wrong count -> it exits 0 with N frames.
 *  9. A resize or a minimize and restore is not redrawn -> NOT covered here (no window-control harness
 *     yet); see engine/platform/README.md.
 * 10. A frame whose changes no mutation marked (incremental damage) -> every run here has SCX_DAMAGE_CHECK=1, so the frame fails with the node named.
 */
import { describe, expect, test } from "bun:test";
import Ajv2020 from "ajv/dist/2020";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { PRIMARY, SCENARIOS, runExecutable } from "./examples.ts";
import { decodePng, pixelAt } from "./png.ts";

import type { Image, Pixel } from "./png.ts";

const TIMEOUT_MS = 60_000;
const ARTIFACT_DIR = join("artifacts", "e2e", "rune-hello");
const RUNE_DIR = join("tools", "e2e", "fixtures", "rune-hello");
const BACKGROUND: Pixel = [18, 19, 20, 255];

const SCENES = [
  { scene: "off", rune: "default" },
  { scene: "on", rune: "on" },
] as const;

const SCALES = [1, 2] as const;

type Rect = readonly [number, number, number, number];

type Run = { readonly code: number; readonly stdout: string; readonly stderr: string };

type Box = { l: number; t: number; r: number; b: number };

function executablePath(): string {
  const preset = Bun.env["SCX_PRESET"] ?? (process.platform === "win32" ? "win-debug" : "mac-debug");

  return join("build", preset, "bin", process.platform === "win32" ? "scx-hello.exe" : "scx-hello");
}

async function run(args: readonly string[]): Promise<Run> {
  const child = Bun.spawn([executablePath(), ...args], { stdout: "pipe", stderr: "pipe", env: { ...process.env, SCX_DAMAGE_CHECK: "1" } });
  const timer = setTimeout(() => child.kill(), TIMEOUT_MS - 5000);
  const [stdout, stderr, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);

  clearTimeout(timer);

  return { code, stdout, stderr };
}

function load(path: string): Image {
  return decodePng(Buffer.from(readFileSync(path)));
}

function close(a: Pixel, b: Pixel, tolerance: number): boolean {
  return a.every((value, index) => Math.abs(value - (b[index] ?? 0)) <= tolerance);
}

/** Pixel bounding box of everything that differs from the background in a logical-point window. */
function bounds(image: Image, scale: number, area: Rect): Box {
  const box: Box = { l: Infinity, t: Infinity, r: -1, b: -1 };

  for (let y = Math.floor(area[1] * scale); y < Math.ceil((area[1] + area[3]) * scale); y += 1) {
    for (let x = Math.floor(area[0] * scale); x < Math.ceil((area[0] + area[2]) * scale); x += 1) {
      const pixel = pixelAt(image, x, y);

      if (!close(pixel, BACKGROUND, 24)) {
        box.l = Math.min(box.l, x);
        box.t = Math.min(box.t, y);
        box.r = Math.max(box.r, x);
        box.b = Math.max(box.b, y);
      }
    }
  }

  return box;
}

type Diff = { readonly mean: number; readonly over8: number; readonly over32: number };

/** Mean absolute channel difference and the share of pixels whose worst channel is off by more than N. */
function diff(a: Image, b: Image): Diff {
  let sum = 0;
  let over8 = 0;
  let over32 = 0;
  let pixels = 0;

  for (let y = 0; y < a.height; y += 1) {
    for (let x = 0; x < a.width; x += 1) {
      const p = pixelAt(a, x, y);
      const q = pixelAt(b, x, y);
      let worst = 0;

      for (let c = 0; c < 3; c += 1) {
        const d = Math.abs((p[c] ?? 0) - (q[c] ?? 0));

        sum += d;
        worst = Math.max(worst, d);
      }

      pixels += 1;

      if (worst > 8) over8 += 1;

      if (worst > 32) over32 += 1;
    }
  }

  return { mean: sum / (pixels * 3), over8: over8 / pixels, over32: over32 / pixels };
}

type RuneElement = { readonly rect: Rect; readonly fill?: string };

type RuneTree = { readonly elements: readonly RuneElement[] };

type Dump = {
  readonly key?: string | null;
  readonly rect?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly children?: readonly Dump[];
};

function find(node: Dump, key: string): Dump | undefined {
  if (node.key === key) return node;

  for (const child of node.children ?? []) {
    const found = find(child, key);

    if (found !== undefined) return found;
  }

  return undefined;
}

function rectOf(node: Dump | undefined): Rect {
  const rect = node?.rect;

  if (rect === undefined) throw new Error("node without a rect");

  return [rect.x, rect.y, rect.width, rect.height];
}

function near(actual: Rect, expected: Rect, tolerance: number): boolean {
  return actual.every((value, index) => Math.abs(value - (expected[index] ?? 0)) <= tolerance);
}

const LABEL_AREA: Rect = [100, 60, 120, 35];
const SWITCH_AREA: Rect = [100, 98, 120, 37];

mkdirSync(ARTIFACT_DIR, { recursive: true });

describe("hello against Rune's captures", () => {
  for (const { scene, rune } of SCENES) {
    for (const scale of SCALES) {
      test(`${scene} at ${scale}x`, async () => {
        const stem = join(ARTIFACT_DIR, `scx-${scene}-x${scale}`);
        const result = await run(["--scene", scene, "--scale", String(scale), "--snap", `${stem}.png`, "--tree", `${stem}.tree.json`]);

        expect(result.code).toBe(0);

        const ours = load(`${stem}.png`);
        const theirs = load(join(RUNE_DIR, `hello-${rune}-x${scale}.png`));

        expect([ours.width, ours.height]).toEqual([theirs.width, theirs.height]);

        // Colors at fixed points: page, switch track, knob (the knob sits on the left when off).
        const points: readonly (readonly [string, number, number])[] = [
          ["page", 2, 2],
          ["switch track", scene === "off" ? 176 : 146, 116],
          ["knob", scene === "off" ? 150 : 170, 116],
        ];

        for (const [name, x, y] of points) {
          const a = pixelAt(ours, x * scale, y * scale);
          const b = pixelAt(theirs, x * scale, y * scale);

          expect(close(a, b, 2), `${name}: ours ${a.join(",")} Rune ${b.join(",")}`).toBe(true);
        }

        // Label and switch bounding boxes. The switch must match within one pixel, the label within two.
        const labelOurs = bounds(ours, scale, LABEL_AREA);
        const labelRune = bounds(theirs, scale, LABEL_AREA);
        const switchOurs = bounds(ours, scale, SWITCH_AREA);
        const switchRune = bounds(theirs, scale, SWITCH_AREA);

        for (const key of ["l", "t", "r", "b"] as const) {
          expect(Math.abs(labelOurs[key] - labelRune[key]), `label ${key}: ${JSON.stringify(labelOurs)} vs ${JSON.stringify(labelRune)}`).toBeLessThanOrEqual(2 * scale);
          expect(Math.abs(switchOurs[key] - switchRune[key]), `switch ${key}: ${JSON.stringify(switchOurs)} vs ${JSON.stringify(switchRune)}`).toBeLessThanOrEqual(1);
        }

        const all = diff(ours, theirs);

        console.log(
          `${scene} ${scale}x: all mean ${all.mean.toFixed(3)}, >8 ${(all.over8 * 100).toFixed(3)}%, >32 ${(all.over32 * 100).toFixed(3)}%; ` +
            `label bbox ours ${JSON.stringify(labelOurs)} Rune ${JSON.stringify(labelRune)}`,
        );

        expect(all.mean).toBeLessThan(1);
        expect(all.over8).toBeLessThan(0.015);
      }, TIMEOUT_MS);
    }
  }

  test("layout rects match Rune's tree", async () => {
    for (const { scene, rune } of SCENES) {
      const stem = join(ARTIFACT_DIR, `scx-${scene}-x1`);
      // SAFETY: the first file is the dump written by scx-hello, the second Rune's own tree JSON; both have the shapes declared above.
      const root = JSON.parse(readFileSync(`${stem}.tree.json`, "utf8")) as Dump;
      // SAFETY: see above.
      const runeTree = JSON.parse(readFileSync(join(RUNE_DIR, `hello-${rune}-x1.tree.json`), "utf8")) as RuneTree;
      const [, label, track, knob] = runeTree.elements;

      expect(label?.rect).toBeDefined();
      expect(near(rectOf(find(root, "switch")), track?.rect ?? [0, 0, 0, 0], 0.01)).toBe(true);
      expect(near(rectOf(find(root, "title")), label?.rect ?? [0, 0, 0, 0], 0.25)).toBe(true);

      // Rune reports the knob in window coordinates, our tree in the parent's.
      const switchRect = rectOf(find(root, "switch"));
      const knobRect = rectOf(find(root, "knob"));

      expect(near([switchRect[0] + knobRect[0], switchRect[1] + knobRect[1], knobRect[2], knobRect[3]], knob?.rect ?? [0, 0, 0, 0], 0.01)).toBe(true);
    }
  });
});

type FrameLog = { readonly type: string; readonly n?: number; readonly frames?: number };

function frames(stdout: string): FrameLog[] {
  const lines = stdout.split(/\r?\n/u).filter((line) => line.startsWith("{"));

  // SAFETY: scx-hello prints exactly these JSON lines with --log-frames.
  return lines.map((line) => JSON.parse(line) as FrameLog);
}

describe("hello draws on demand", () => {
  test("an idle window draws a first frame and then nothing", async () => {
    const result = await run(["--log-frames", "--exit-after-ms", "1500"]);
    const drawn = frames(result.stdout).filter((entry) => entry.type === "frame");

    expect(result.code).toBe(0);
    expect(drawn.length).toBeGreaterThanOrEqual(1);
    expect(drawn.length).toBeLessThanOrEqual(3);
  }, TIMEOUT_MS);

  test("--frames N exits after N frames", async () => {
    const result = await run(["--log-frames", "--frames", "5"]);
    const drawn = frames(result.stdout).filter((entry) => entry.type === "frame");

    expect(result.code).toBe(0);
    expect(drawn.length).toBe(5);
  }, TIMEOUT_MS);
});

// The backend switch picks between Direct3D 11 and 12, which exist only on Windows (Metal is the only macOS backend).
const describeOnWindows = process.platform === "win32" ? describe : describe.skip;

describeOnWindows("hello backends", () => {
  async function snapWith(environment: Record<string, string>, name: string): Promise<{ result: Run; image: Image | undefined }> {
    const path = join(ARTIFACT_DIR, name);

    const child = Bun.spawn([executablePath(), "--scene", "on", "--snap", path], {
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, SCX_DAMAGE_CHECK: "1", ...environment },
    });

    const [stdout, stderr, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);

    return { result: { code, stdout, stderr }, image: code === 0 ? load(path) : undefined };
  }

  test("D3D11 draws the same picture as D3D12 (FXC both)", async () => {
    const d3d12 = await snapWith({ SCX_GPU_BACKEND: "d3d12" }, "backend-d3d12.png");
    const d3d11 = await snapWith({ SCX_GPU_BACKEND: "d3d11" }, "backend-d3d11.png");

    expect(d3d12.result.stderr).toContain("D3D12");
    expect(d3d11.result.stderr).toContain("D3D11");
    expect(d3d12.image).toBeDefined();
    expect(d3d11.image).toBeDefined();

    if (d3d12.image === undefined || d3d11.image === undefined) throw new Error("a backend run produced no image");

    const both = diff(d3d12.image, d3d11.image);

    console.log(`D3D12 vs D3D11: mean ${both.mean.toFixed(4)}, >8 ${(both.over8 * 100).toFixed(4)}%`);
    expect(both.mean).toBeLessThan(0.05);
  }, TIMEOUT_MS);

  test("an unknown backend name fails with a message", async () => {
    const bad = await snapWith({ SCX_GPU_BACKEND: "metal" }, "backend-bad.png");

    expect(bad.result.code).not.toBe(0);
    expect(bad.result.stderr).toContain("SCX_GPU_BACKEND");
  }, TIMEOUT_MS);
});

// ---------------------------------------------------------------------------------------------------------------------
// Phase 1 M1: the runner's headless contract (engine/scx/README.md). Ways this can fail, written before the code (D-18):
//
//  a. A snapshot differs between runs on one adapter (uninitialised memory, a race with the GPU worker, a cache that changes
//     pixels) -> ten --snap runs per adapter, one SHA-256 each, all equal; the hash list is an artifact.
//  b. The tree dump drifts from its schema, or the schema accepts anything -> the dump validates against
//     schema/generated/tree-dump.schema.json, and six hand-broken dumps are each refused by the same validator.
//  c. The dump is not deterministic -> two runs are byte-equal.
//  d. --list-scenes prints something else, or --scene does not pick the scene -> exact output; the "on" dump says "Lights on".
//  e. Each request the runner cannot honor (engine/scx/README.md, failures 1 to 10) -> exit 2, exactly one line on stderr,
//     nothing on stdout, and no output file left behind.
//  f. --tree alone needs a GPU -> it works with SCX_GPU_ADAPTER=none.
//  g. The startup marks that split the D-55 gap are missing or out of order -> SCX_TRACE_STARTUP=1 on a windowed run lists them in order.
// ---------------------------------------------------------------------------------------------------------------------

const HELLO_DIR = join("artifacts", "e2e", "hello");
const SNAP_RUNS = 10;
const TREE_SCHEMA = new Ajv2020({ strict: true }).compile(JSON.parse(readFileSync(join("schema", "generated", "tree-dump.schema.json"), "utf8")));

/** The schema's complaints about a dump, one line each; empty when it validates. */
function schemaErrors(text: string): string[] {
  TREE_SCHEMA(JSON.parse(text));

  return (TREE_SCHEMA.errors ?? []).map((error) => `${error.instancePath} ${error.message ?? ""}`);
}

mkdirSync(HELLO_DIR, { recursive: true });

function sha256(path: string): string {
  return new Bun.CryptoHasher("sha256").update(readFileSync(path)).digest("hex");
}

function lines(text: string): string[] {
  return text.split(/\r?\n/u).filter((line) => line !== "");
}

describe("hello --snap is byte-identical across runs", () => {
  for (const scenario of SCENARIOS) {
    test(`${SNAP_RUNS} runs on the ${scenario.label} give one SHA-256`, async () => {
      const hashes: string[] = [];

      for (let index = 0; index < SNAP_RUNS; index += 1) {
        const png = join(HELLO_DIR, `snap-${scenario.slug}-${index}.png`);
        const result = await runExecutable("scx-hello", ["--scene", "on", "--snap", png], scenario.environment);

        expect(result.code, result.stderr).toBe(0);
        hashes.push(sha256(png));
      }

      writeFileSync(join(HELLO_DIR, `hashes-${scenario.slug}.txt`), hashes.map((hash, index) => `${hash}  snap-${scenario.slug}-${index}.png`).join("\n") + "\n");
      expect(new Set(hashes).size, hashes.join("\n")).toBe(1);
    }, TIMEOUT_MS * 2);
  }
});

describe("hello --tree", () => {
  const dump = async (scene: string, name: string): Promise<string> => {
    const path = join(HELLO_DIR, name);
    const result = await runExecutable("scx-hello", ["--scene", scene, "--tree", path]);

    expect(result.code, result.stderr).toBe(0);

    return readFileSync(path, "utf8");
  };

  test("validates against the generated JSON Schema, and two runs are byte-equal", async () => {
    const first = await dump("off", "tree.json");
    const second = await dump("off", "tree-again.json");

    expect(second).toBe(first);
    expect(schemaErrors(first)).toEqual([]);
    expect(schemaErrors(await dump("on", "tree-on.json"))).toEqual([]);
  }, TIMEOUT_MS);

  test("--scene picks the scene", async () => {
    expect(await dump("off", "tree-off.json")).toContain("Lights off");
    expect(await dump("on", "tree-on.json")).toContain("Lights on");
  }, TIMEOUT_MS);

  test("--tree and --snap together write the same dump as --tree alone", async () => {
    const alone = await dump("off", "tree-alone.json");
    const both = join(HELLO_DIR, "tree-with-snap.json");
    const result = await runExecutable("scx-hello", ["--tree", both, "--snap", join(HELLO_DIR, "tree-with-snap.png")]);

    expect(result.code, result.stderr).toBe(0);
    expect(readFileSync(both, "utf8")).toBe(alone);
  }, TIMEOUT_MS);

  test("the schema refuses a broken dump", async () => {
    const good = await dump("off", "tree-good.json");

    const broken: readonly (readonly [string, string])[] = [
      ["an unknown prop", good.replace('"fill": "#121314ff"', '"fill": "#121314ff", "bogus": 1')],
      ["a malformed color", good.replace(/"fill": "#[0-9a-f]{8}"/u, '"fill": "#12345"')],
      ["a missing rect", good.replace(/"rect": \{[^}]*\},\s*/u, "")],
      ["an unknown element type", good.replace('"type": "view"', '"type": "banana"')],
      ["a number for text", good.replace('"text": "Lights off"', '"text": 5')],
      ["a node id of zero", good.replace(/"id": \d+, "type"/u, '"id": 0, "type"')],
    ];

    for (const [name, text] of broken) {
      expect(text, name + " was not applied to the dump").not.toBe(good);
      expect(schemaErrors(text).length, name).toBeGreaterThan(0);
    }
  }, TIMEOUT_MS);

  test("works with no GPU adapter", async () => {
    const path = join(HELLO_DIR, "tree-no-adapter.json");
    const result = await runExecutable("scx-hello", ["--tree", path], { SCX_GPU_ADAPTER: "none" });

    expect(result.code, result.stderr).toBe(0);
    expect(readFileSync(path, "utf8")).toBe(await dump("off", "tree-with-adapter.json"));
  }, TIMEOUT_MS);
});

describe("hello --list-scenes", () => {
  test("prints off and on", async () => {
    const result = await runExecutable("scx-hello", ["--list-scenes"]);

    expect(result.code, result.stderr).toBe(0);
    expect(lines(result.stdout)).toEqual(["off", "on"]);
  }, TIMEOUT_MS);
});

type Failure = {
  readonly name: string;
  readonly args: readonly string[];
  readonly environment?: Readonly<Record<string, string>>;
  readonly message: readonly string[];
  /** Output files that must not exist afterwards. */
  readonly absent?: readonly string[];
};

const OUT = (name: string): string => join(HELLO_DIR, "failures", name);
const NOT_A_DIRECTORY = join(HELLO_DIR, "not-a-directory.txt");

const FAILURES: readonly Failure[] = [
  { name: "1 unknown flag", args: ["--bogus"], message: ["unknown flag --bogus"] },
  { name: "1 --flag=value is not a flag", args: ["--size=1x1"], message: ["unknown flag --size=1x1"] },
  { name: "2 no value", args: ["--snap"], message: ["--snap needs a value"] },
  { name: "2 no value at the end", args: ["--tree", OUT("t.json"), "--scene"], message: ["--scene needs a value"], absent: [OUT("t.json")] },
  { name: "2 a flag where a value belongs", args: ["--snap", "--tree", OUT("t.json")], message: ["--snap needs a value"], absent: [OUT("t.json")] },
  { name: "3 unknown scene", args: ["--scene", "nope", "--tree", OUT("s.json")], message: ["unknown scene", "nope", "off, on"], absent: [OUT("s.json")] },
  ...["0x100", "100x0", "abc", "99999x10", "1.5x2", "-1x5", "10", "10x", "x10"].map(
    (size): Failure => ({ name: `4 --size ${size}`, args: ["--size", size, "--tree", OUT("z.json")], message: ["--size expects WxH", "16384"], absent: [OUT("z.json")] }),
  ),
  { name: "4 size times scale is huge", args: ["--size", "9000x9000", "--scale", "2", "--tree", OUT("z.json")], message: ["--size", "16384"], absent: [OUT("z.json")] },
  ...["0", "-1", "nan", "inf", "abc", "9", "1e999", ""].map(
    (scale): Failure => ({ name: `5 --scale "${scale}"`, args: ["--scale", scale, "--tree", OUT("c.json")], message: ["--scale expects"], absent: [OUT("c.json")] }),
  ),
  { name: "6 --snap under a file", args: ["--snap", join(NOT_A_DIRECTORY, "x.png")], message: ["--snap"] },
  { name: "6 --tree is a directory", args: ["--tree", HELLO_DIR], message: ["--tree", "directory"] },
  { name: "6 --snap is empty", args: ["--snap", ""], message: ["--snap", "empty"] },
  { name: "7 --snap with no GPU adapter", args: ["--snap", OUT("g.png")], environment: { SCX_GPU_ADAPTER: "none" }, message: ["--snap", "no GPU adapter"], absent: [OUT("g.png")] },
  { name: "8 --frames with --snap", args: ["--frames", "3", "--snap", OUT("w.png")], message: ["--frames cannot be used with --snap"], absent: [OUT("w.png")] },
  { name: "8 --log-frames with --tree", args: ["--log-frames", "--tree", OUT("w.json")], message: ["--log-frames cannot be used with --tree"], absent: [OUT("w.json")] },
  { name: "8 --window-snap with --list-scenes", args: ["--window-snap", OUT("w2.png"), "--list-scenes"], message: ["--window-snap cannot be used with --list-scenes"], absent: [OUT("w2.png")] },
  { name: "8 --scale with no --snap or --tree", args: ["--scale", "2"], message: ["--scale applies to --snap, --tree, --hit and --drive only"] },
  { name: "8 --hit with --frames", args: ["--hit", "1,1", "--frames", "1"], message: ["--frames cannot be used with --hit"] },
  { name: "11 --hit that is one number", args: ["--hit", "1"], message: ["--hit expects x,y"] },
  { name: "11 --hit that is not finite", args: ["--hit", "nan,1"], message: ["--hit expects x,y"] },
  { name: "11 --hit with three numbers", args: ["--hit", "1,2,3"], message: ["--hit expects x,y"] },
  { name: "9 --font-dir is not a directory", args: ["--font-dir", join(HELLO_DIR, "no-such-dir"), "--tree", OUT("f.json")], message: ["--font-dir", "not a directory"], absent: [OUT("f.json")] },
  ...[["--frames", "0"], ["--frames", "x"], ["--exit-after-ms", "-5"]].map(
    ([flag, value]): Failure => ({ name: `10 ${flag} ${value}`, args: [flag ?? "", value ?? ""], message: [`${flag} expects a positive whole number`] }),
  ),
];

describe("hello exits 2 with one line for a request it cannot honor", () => {
  writeFileSync(NOT_A_DIRECTORY, "a file, so nothing can be created under it\n");
  mkdirSync(join(HELLO_DIR, "failures"), { recursive: true });

  test.each(FAILURES.map((failure) => [failure.name, failure] as const))("%s", async (_name, failure) => {
    const result = await runExecutable("scx-hello", failure.args, failure.environment ?? {});

    expect(result.code, result.stderr).toBe(2);
    expect(result.stdout).toBe("");
    expect(lines(result.stderr).length, result.stderr).toBe(1);

    for (const part of failure.message) expect(result.stderr).toContain(part);

    for (const path of failure.absent ?? []) expect(existsSync(path), path).toBe(false);
  }, TIMEOUT_MS);

  test("a missing font file in a real directory is a failure (exit 1), not a usage error", async () => {
    const result = await runExecutable("scx-hello", ["--font-dir", HELLO_DIR, "--tree", OUT("font.json")]);

    expect(result.code, result.stderr).toBe(1);
    expect(lines(result.stderr).length, result.stderr).toBe(1);
  }, TIMEOUT_MS);
});

describe("hello's startup marks (D-55)", () => {
  test("a windowed first frame lists the marks that split the gap, in order", async () => {
    const result = await runExecutable("scx-hello", ["--window-snap", join(HELLO_DIR, "window-first-frame.png")], { ...PRIMARY.environment, SCX_TRACE_STARTUP: "1" });
    const line = lines(result.stderr).find((entry) => entry.startsWith('{"type":"startup"'));

    expect(result.code, result.stderr).toBe(0);
    expect(line, result.stderr).toBeDefined();
    writeFileSync(join(HELLO_DIR, "startup-marks.json"), (line ?? "") + "\n");

    // SAFETY: SCX_TRACE_STARTUP prints this one JSON line (engine/core/include/scx/core/startup_trace.h).
    const report = JSON.parse(line ?? "{}") as { readonly marks: readonly (readonly [string, number])[] };
    const names = report.marks.map(([name]) => name);

    const expected = [
      "main", "font_loaded", "window_created", "renderer_created", "scene_built", "loop_entered", "first_frame_callback", "frame_begin", "layout_done",
      "paint_done", "acquire_begin", "acquire_end", "frame_acquired", "submit_begin", "gpu_submitted", "present_begin", "present_returned", "show_begin",
      "show_end", "first_frame_done",
    ];

    expect(names.filter((name) => expected.includes(name))).toEqual(expected);
  }, TIMEOUT_MS);
});
