/**
 * `--drive` (tear T1, D-63): the failure list is "Failure list: --drive and the planted bugs" in engine/scx/README.md, rows 24 to 33,
 * written before the code. The case names:
 *  24. Conflicting flags exit 2. [drive-flag-conflicts]
 *  25. A bad line is one error line and the run goes on. [drive-bad-line]
 *  26. A failed step is one error line and the run goes on. [drive-failed-step]
 *  27. End of input in every shape. [drive-eof]
 *  28. Each reply is written and flushed before the next line is read. [drive-reply-order]
 *  29. call of a missing, throwing or non-function name. [drive-call]
 *  30. state says what is true. [drive-state-honest]
 *  31. tap.json fed line by line equals --script tap.json. [drive-equals-script]
 *  32. A very long line. [drive-long-line]
 *  33. SCX_PLANT_BUG with no planted bugs, or an unknown plant. [plant-env-refused]
 * A shader plant whose text is not there exactly once must not run (tools/ref/README.md, row R86). [guard-seen]
 */

import { beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { bundleApp } from "../../packages/solid/bundle.ts";
import { readScene } from "../ref/scene.ts";

import { binary, DEFAULT_BACKEND } from "./js.ts";
import { tapScriptInto } from "./script-helpers.ts";

import type { RefScene } from "../ref/scene.ts";

/** Outputs sit in artifacts/e2e/drive/. The host is scx-app with a Solid bundle; the tap script is Phase 1's tap.json. */
const DIRECTORY = join("artifacts", "e2e", "drive");
const HELLO = join(DIRECTORY, "hello.js");
const TIMER = join(DIRECTORY, "timer.js");
const FIELDS = join(DIRECTORY, "fields.js");
const TIMEOUT_MS = 60_000;

/** A reply line of --drive or --script: the fields the cases read. */
type Line = { readonly type?: string; readonly n?: number; readonly message?: string; readonly treeHash?: string; readonly sha256?: string; readonly size?: readonly number[]; readonly damage?: string; readonly kept?: boolean; readonly key?: string | null; readonly id?: number | null; readonly scene?: { readonly rects: number; readonly glyphs: number; readonly runs: number }; readonly handlers?: number | null; readonly jsEntries?: number | null };

type Done = { readonly code: number | null; readonly out: string; readonly err: string; readonly lines: readonly Line[] };

function parse(out: string): Line[] {
  // SAFETY: --drive and --script print one JSON object per line (engine/scx/src/drive.cc, the script machine).
  return out.split(/\r?\n/u).filter((line) => line.startsWith("{")).map((line) => JSON.parse(line) as Line);
}

async function drive(args: readonly string[], input: string | Uint8Array, env: Readonly<Record<string, string>> = {}): Promise<Done> {
  const child = Bun.spawn([binary("scx-app", DEFAULT_BACKEND), "--drive", ...args], { stdin: "pipe", stdout: "pipe", stderr: "pipe", env: { ...process.env, ...env } });
  const timer = setTimeout(() => child.kill(), TIMEOUT_MS);

  void child.stdin.write(input);
  void child.stdin.end();
  const [out, err, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);

  clearTimeout(timer);

  return { code, out, err, lines: parse(out) };
}

const hello = ["--bundle", HELLO];

beforeAll(async () => {
  mkdirSync(DIRECTORY, { recursive: true });
  await bundleApp(join("examples", "hello", "app.tsx"), HELLO);
  await bundleApp(join("tools", "e2e", "fixtures", "timers", "fill-timer.tsx"), TIMER);
  await bundleApp(join("tools", "e2e", "fixtures", "scene", "fields.tsx"), FIELDS);
}, TIMEOUT_MS);

describe("--drive", () => {
  test("[drive-flag-conflicts] each conflicting flag exits 2 and names both", async () => {
    for (const flag of [["--script", "x.json"], ["--snap", "x.png"], ["--tree", "x.json"], ["--hit", "1,1"], ["--after-snap", "x.png"], ["--after-tree", "x.json"], ["--bench-updates", "2"], ["--frames", "3"]]) {
      const run = await drive([...hello, ...flag], "");

      expect(run.code).toBe(2);
      expect(run.err).toContain("--drive");
      expect(run.err).toContain(flag[0] ?? "");
    }
  }, TIMEOUT_MS);

  test("[drive-bad-line] a bad line is one error line with its number, and the run goes on and ends 1", async () => {
    const run = await drive(hello, 'not json\n[1]\n{}\n{"step":"nope"}\n{"step":"state","x":1}\n{"step":"pointer"}\n{"step":"state"}\n');

    expect(run.code).toBe(1);
    expect(run.lines.map((line) => line.type)).toEqual(["error", "error", "error", "error", "error", "error", "state"]);
    expect(String(run.lines[0]?.message)).toContain("line 1");
    expect(String(run.lines[4]?.message)).toContain('"x"');
  }, TIMEOUT_MS);

  test("[drive-failed-step] a failed step is one error line, and the tree stays as it was", async () => {
    const run = await drive(hello, '{"step":"state"}\n{"step":"assert","key":"nokey","text":"x"}\n{"step":"pointer","action":"tap","key":"nokey"}\n{"step":"state"}\n');

    expect(run.code).toBe(1);
    expect(run.lines.map((line) => line.type)).toEqual(["state", "error", "error", "state"]);
    expect(run.lines[0]?.treeHash).toBe(run.lines[3]?.treeHash);
    expect(String(run.lines[1]?.message)).toContain("nokey");
  }, TIMEOUT_MS);

  test("[drive-eof] no input, a last line with no newline, CRLF and blank lines", async () => {
    const none = await drive(hello, "");

    expect(none.code).toBe(0);
    expect(none.out).toBe("");
    const last = await drive(hello, '{"step":"state"}');

    expect(last.code).toBe(0);
    expect(last.lines).toHaveLength(1);
    const crlf = await drive(hello, '\r\n{"step":"state"}\r\n\n  \n{"step":"state"}\r\n');

    expect(crlf.code).toBe(0);
    expect(crlf.lines.map((line) => line.n)).toEqual([1, 2]);
  }, TIMEOUT_MS);

  test("[drive-reply-order] a host that sends one line and waits gets one reply before it sends the next", async () => {
    const child = Bun.spawn([binary("scx-app", DEFAULT_BACKEND), "--drive", ...hello], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    const reader = child.stdout.getReader();
    const decoder = new TextDecoder();
    let buffered = "";
    const timer = setTimeout(() => child.kill(), TIMEOUT_MS);

    try {
      for (const n of [1, 2, 3]) {
        void child.stdin.write('{"step":"state"}\n');
        void child.stdin.flush();

        while (!buffered.includes("\n")) {
          const chunk = await reader.read();

          if (chunk.done) throw new Error("scx-app ended while a reply was awaited");
          buffered += decoder.decode(chunk.value, { stream: true });
        }

        const line = buffered.slice(0, buffered.indexOf("\n"));

        buffered = buffered.slice(buffered.indexOf("\n") + 1);
        expect(JSON.parse(line).n).toBe(n);
      }
    } finally {
      clearTimeout(timer);
      void child.stdin.end();
      await child.exited;
    }
  }, TIMEOUT_MS);

  test("[drive-call] a missing or non-function name and a call on no name are error lines", async () => {
    const run = await drive(hello, '{"step":"call","fn":"nothing"}\n{"step":"call","fn":"Math"}\n{"step":"call","fn":""}\n{"step":"call"}\n');

    expect(run.code).toBe(1);
    expect(run.lines.map((line) => line.type)).toEqual(["error", "error", "error", "error"]);
    expect(run.err).toContain("nothing");
  }, TIMEOUT_MS);

  test("[drive-state-honest] a timer due is reported, and it runs only when the clock moves", async () => {
    const run = await drive(["--bundle", TIMER], '{"step":"state"}\n{"step":"wait","ms":399}\n{"step":"state"}\n{"step":"wait","ms":1}\n{"step":"state"}\n');
    const states = run.lines.filter((line) => line.type === "state");

    expect(run.code).toBe(0);
    expect(states[0]).toMatchObject({ timers: 1, nextTimer: 400, clock: 0, pendingBatch: false });
    expect(states[1]).toMatchObject({ timers: 1, nextTimer: 400, clock: 399 });
    expect(states[2]).toMatchObject({ timers: 0, nextTimer: null, clock: 400, pendingBatch: false });
    expect(states[0]?.treeHash).toBe(states[1]?.treeHash);
    expect(states[2]?.treeHash).not.toBe(states[1]?.treeHash);
  }, TIMEOUT_MS);

  test("[drive-equals-script] tap.json fed line by line gives the same step lines, trace and tree as --script", async () => {
    const script = tapScriptInto(DIRECTORY);
    const steps: object[] = JSON.parse(readFileSync(script, "utf8"));
    const names = ["script", "drive"];
    const paths = (name: string) => ({ trace: join(DIRECTORY, `${name}.trace.jsonl`), tree: join(DIRECTORY, `${name}.tree.json`) });
    // The script's tree and snap steps write where the file says; the run writes its final tree where --tree says.
    const ran: Done[] = [];

    for (const name of names) {
      ran.push(await (async () => {
        const { trace, tree } = paths(name);

        if (name === "script") {
          const child = Bun.spawn([binary("scx-app", DEFAULT_BACKEND), ...hello, "--script", script, "--trace", trace, "--tree", tree], { stdout: "pipe", stderr: "pipe" });
          const [out, , code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);

          return { code, out, err: "", lines: parse(out) };
        }

        const input = `${steps.map((step) => JSON.stringify(step)).join("\n")}\n${JSON.stringify({ step: "tree", path: tree })}\n`;

        return drive([...hello, "--trace", trace], input);
      })());
    }

    const stepLines = (done: { readonly lines: readonly Line[] }) => done.lines.filter((line) => line.type === "step").slice(0, steps.length);

    expect(ran[0]?.code).toBe(0);
    expect(ran[1]?.code).toBe(0);
    expect(stepLines(ran[1] ?? { lines: [] })).toEqual(stepLines(ran[0] ?? { lines: [] }));
    expect(readFileSync(paths("drive").tree, "utf8")).toBe(readFileSync(paths("script").tree, "utf8"));
    expect(readFileSync(paths("drive").trace, "utf8")).toBe(readFileSync(paths("script").trace, "utf8"));
  }, TIMEOUT_MS);

  test("[drive-long-line] a line over 16 MiB and a line of NUL bytes are error lines and the run goes on", async () => {
    const huge = new Uint8Array(17 * 1024 * 1024).fill(0x61);
    const nul = new Uint8Array(1000);
    const input = Buffer.concat([huge, Buffer.from("\n"), nul, Buffer.from('\n{"step":"state"}\n')]);
    const run = await drive(hello, input);

    expect(run.code).toBe(1);
    expect(run.lines.map((line) => line.type)).toEqual(["error", "error", "state"]);
    expect(String(run.lines[0]?.message)).toContain("longer than");
  }, TIMEOUT_MS);

  test("[plant-env-refused] SCX_PLANT_BUG names no plant, or this build has no planted bugs: exit 2 naming the variable", async () => {
    const unknown = await drive(hello, '{"step":"state"}', { SCX_PLANT_BUG: "no-such-plant" });

    expect(unknown.code).toBe(2);
    expect(unknown.err).toContain("SCX_PLANT_BUG=no-such-plant");
    expect(unknown.err).toContain("dump-text-width");
    const release = Bun.env["SCX_RELEASE_PRESET"];

    if (release !== undefined) {
      const child = Bun.spawn([join("build", release, "bin", process.platform === "win32" ? "scx-app.exe" : "scx-app"), "--drive", ...hello], { stdin: "pipe", stdout: "pipe", stderr: "pipe", env: { ...process.env, SCX_PLANT_BUG: "dump-text-width" } });

      void child.stdin.end();
      const [err, code] = [await child.stderr.text(), await child.exited];

      expect(code).toBe(2);
      expect(err).toContain("no planted bugs");
    }
  }, TIMEOUT_MS);

  test("[guard-seen] a shader plant whose text is missing or occurs twice stops the run with exit 2, naming the plant", async () => {
    for (const [plant, places] of [["shader-find-missing", "0 times"], ["shader-find-twice", "2 times"]] as const) {
      const run = await drive(hello, '{"step":"snap"}\n', { SCX_PLANT_BUG: plant, SCX_SHADER_CACHE: "off" });

      expect(run.code).toBe(2);
      expect(run.err).toContain(plant);
      expect(run.err).toContain(places);
      expect(run.lines.filter((line) => line.type === "snap")).toEqual([]);
    }
  }, TIMEOUT_MS);
});

/** The snap and hit steps (tear T2): rows 36 to 49 of engine/scx/README.md that need only the hello app. */
describe("--drive snap and hit", () => {
  test("[snap-hash-is-pixels] the hash is the SHA-256 of the raw pixels the same step wrote, and an unchanged tree hashes the same", async () => {
    const raw = join(DIRECTORY, "snap.raw");
    const run = await drive(hello, `{"step":"snap","raw":${JSON.stringify(raw)}}\n{"step":"snap"}\n`);
    const bytes = readFileSync(raw);
    const [width, height] = run.lines[0]?.size ?? [0, 0];

    expect(run.code).toBe(0);
    expect(bytes.length).toBe(width! * height! * 4);
    expect(run.lines[0]?.sha256).toBe(new Bun.CryptoHasher("sha256").update(bytes).digest("hex"));
    expect(run.lines[1]?.sha256).toBe(run.lines[0]?.sha256);
  }, TIMEOUT_MS);

  test("[snap-cold-honest] cold forgets the kept frame and a later snap keeps it; cull false gives the same bytes here", async () => {
    const run = await drive(hello, '{"step":"snap"}\n{"step":"snap"}\n{"step":"snap","cold":true}\n{"step":"snap","cull":false}\n');

    expect(run.code).toBe(0);
    expect(run.lines.map((line) => [line.damage, line.kept])).toEqual([["whole", false], ["incremental", true], ["whole", false], ["full", true]]);
    expect(new Set(run.lines.map((line) => line.sha256)).size).toBe(1);
  }, TIMEOUT_MS);

  test("[snap-bad-field] an unknown field and a non-boolean are error lines, and the run goes on", async () => {
    const run = await drive(hello, '{"step":"snap","bogus":1}\n{"step":"snap","cold":1}\n{"step":"state"}\n');

    expect(run.code).toBe(1);
    expect(run.lines.map((line) => line.type)).toEqual(["error", "error", "state"]);
    expect(String(run.lines[0]?.message)).toContain("bogus");
    expect(String(run.lines[1]?.message)).toContain("cold");
  }, TIMEOUT_MS);

  test("[snap-no-adapter] no GPU adapter is an error line and the tree steps still work", async () => {
    const run = await drive(hello, '{"step":"snap"}\n{"step":"state"}\n', { SCX_GPU_ADAPTER: "none" });

    expect(run.code).toBe(1);
    expect(run.lines.map((line) => line.type)).toEqual(["error", "state"]);
    expect(String(run.lines[0]?.message)).toContain("no GPU adapter");
  }, TIMEOUT_MS);

  test("[snap-one-device] 20 snaps in one process print one adapter line", async () => {
    const run = await drive([...hello, "--size", "320x200"], '{"step":"snap","cold":true}\n'.repeat(20));

    expect(run.code).toBe(0);
    expect(run.err.split("\n").filter((line) => line.includes("adapter"))).toHaveLength(1);
  }, TIMEOUT_MS);

  test("[snap-keeps-state] a snap changes nothing state reads", async () => {
    const run = await drive(hello, '{"step":"state"}\n{"step":"snap"}\n{"step":"state"}\n');
    const [before, , after] = run.lines;

    expect(after).toEqual({ ...before, n: 3 });
  }, TIMEOUT_MS);

  test("[hit-equals-flag] hit gives what --hit gives, and a bad field is an error line", async () => {
    const run = await drive(hello, '{"step":"hit","x":10,"y":10}\n{"step":"hit","x":5000,"y":5000}\n{"step":"hit","x":"a","y":1}\n{"step":"hit","y":1}\n');
    const flag = Bun.spawn([binary("scx-app", DEFAULT_BACKEND), ...hello, "--hit", "10,10"], { stdout: "pipe", stderr: "pipe" });
    // SAFETY: --hit prints one JSON object, the same fields as the hit step.
    const printed = JSON.parse(await new Response(flag.stdout).text()) as Line;

    expect(run.lines.map((line) => line.type)).toEqual(["hit", "hit", "error", "error"]);
    expect([run.lines[0]?.key, run.lines[0]?.id]).toEqual([printed.key, printed.id]);
    expect([run.lines[1]?.key, run.lines[1]?.id]).toEqual([null, null]);
    expect(String(run.lines[2]?.message)).toContain('"x"');
  }, TIMEOUT_MS);

  test("[drive-js-entries] a wait or a tap with nothing to do enters JS zero times, and a timer or a press enters it", async () => {
    const run = await drive(["--bundle", TIMER], '{"step":"state"}\n{"step":"wait","ms":399}\n{"step":"state"}\n{"step":"wait","ms":1}\n{"step":"state"}\n');
    const entries = run.lines.filter((line) => line.type === "state").map((line) => line.jsEntries ?? -1);

    expect(run.code).toBe(0);
    expect(entries[1]).toBe(entries[0]);
    expect(entries[2]).toBeGreaterThan(entries[1] ?? 0);

    const taps = await drive(hello, '{"step":"state"}\n{"step":"pointer","action":"tap","x":5,"y":5}\n{"step":"state"}\n{"step":"pointer","action":"tap","key":"switch"}\n{"step":"state"}\n');
    const states = taps.lines.filter((line) => line.type === "state");
    const [mounted, missed, pressed] = states.map((line) => line.jsEntries ?? -1);

    console.log(`[drive-js-entries] a tap on nothing entered JS ${missed! - mounted!} time(s), a tap on a Pressable ${pressed! - missed!}`);
    expect(taps.code).toBe(0);
    expect(missed! - mounted!).toBe(0);
    expect(pressed! - missed!).toBeGreaterThan(0);
    expect(states[2]?.treeHash).not.toBe(states[1]?.treeHash);
    expect(states[2]).toMatchObject({ pendingBatch: false });
  }, TIMEOUT_MS);

  test("[drive-js-entries-cpp] a C++ app reports no count", async () => {
    const child = Bun.spawn([binary("scx-hello", DEFAULT_BACKEND), "--drive"], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });

    void child.stdin.write('{"step":"state"}\n');
    void child.stdin.end();
    const out = await child.stdout.text();

    await child.exited;
    expect(parse(out)[0]?.jsEntries).toBeNull();
  }, TIMEOUT_MS);

  test("[state-handlers] a JS app has no handler table", async () => {
    const run = await drive(hello, '{"step":"state"}\n');

    expect(run.lines[0]?.handlers).toBeNull();
  }, TIMEOUT_MS);
});

/** The `scene` field of snap (reference renderer R0, D-64): rows 81 to 88 of engine/scx/README.md. */
const snapStep = (fields: { readonly scene?: string | number; readonly raw?: string }) => `${JSON.stringify({ step: "snap", ...fields })}\n`;

const sceneAt = (path: string) => readScene(readFileSync(path));

/** The draw order as letters, so a case can say which kind came first. */
const orderOf = (scene: RefScene) => scene.order.map((draw) => (draw.glyph ? "g" : "r")).join("");

const pixel = (raw: Uint8Array, width: number, x: number, y: number) => [...raw.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)];

const fields = ["--bundle", FIELDS, "--size", "320x200"];

describe("--drive snap scene", () => {
  test("[scene-counts] a hello snap writes a scene whose counts are the reply's and whose size is the picture's", async () => {
    const path = join(DIRECTORY, "hello.scene");
    const raw = join(DIRECTORY, "hello.raw");
    const run = await drive(hello, snapStep({ scene: path, raw }));
    const reply = run.lines[0];
    const scene = sceneAt(path);

    expect(run.code).toBe(0);
    expect(reply?.scene).toMatchObject({ rects: scene.rects.length, glyphs: scene.glyphs.length });
    expect(scene.glyphs.length).toBeGreaterThan(0);
    expect(scene.order).toHaveLength(scene.rects.length + scene.glyphs.length);
    expect(reply?.size).toEqual([scene.width, scene.height]);
    expect(readFileSync(raw).length).toBe(scene.width * scene.height * 4);
    expect(scene.atlas.pixels.length).toBe(scene.atlas.side ** 2);
    expect(scene.atlas.version).toBeGreaterThan(0);
  }, TIMEOUT_MS);

  test("[scene-same-frame] two snaps with a change between them give two scenes, each of its own picture, in tree order", async () => {
    const names = ["before", "after"].map((name) => ({ scene: join(DIRECTORY, `${name}.scene`), raw: join(DIRECTORY, `${name}.raw`) }));
    const input = `${snapStep(names[0]!)}{"step":"call","fn":"scxApp.toggle"}\n${snapStep(names[1]!)}`;
    const run = await drive(fields, input, { SCX_BATCH: "on" });
    const replies = run.lines.filter((line) => line.type === "snap");
    const scenes = names.map((name) => sceneAt(name.scene));

    expect(run.code).toBe(0);
    expect(scenes.map((scene) => scene.rects.at(-1)?.fill)).toEqual([[0x33, 0x77, 0xcc, 255], [0xcc, 0x33, 0x77, 255]]);
    expect(names.map((name) => pixel(readFileSync(name.raw), 320, 260, 40))).toEqual([[0x33, 0x77, 0xcc, 255], [0xcc, 0x33, 0x77, 255]]);
    expect(scenes.map((scene) => orderOf(scene))).toEqual(["rrggr", "rrggr"]);
    expect(replies.map((reply) => reply.scene)).toEqual([{ rects: 3, glyphs: 2, runs: 3 }, { rects: 3, glyphs: 2, runs: 3 }]);
  }, TIMEOUT_MS);

  test("[scene-layout] [scene-header] boxes, a shadow and glyphs painted by C++ come back field by field, at scale 1.5", async () => {
    const path = join(DIRECTORY, "fields.scene");
    const raw = join(DIRECTORY, "fields.raw");
    const run = await drive([...fields, "--scale", "1.5"], snapStep({ scene: path, raw }));
    const scene = sceneAt(path);
    const [shadow, box] = scene.rects;
    const clip = [15, 30, 300, 180] as const;

    expect(run.code).toBe(0);
    expect([scene.width, scene.height, scene.scale]).toEqual([480, 300, 1.5]);
    expect([...(run.lines[0]?.size ?? [])]).toEqual([480, 300]);
    // scx-app's background: the drive interface cannot set the clear color, it is the app's.
    expect(scene.clear).toEqual([Math.fround(18 / 255), Math.fround(19 / 255), Math.fround(20 / 255)]);
    expect(pixel(readFileSync(raw), 480, 479, 299)).toEqual([18, 19, 20, 255]);
    expect(box).toEqual({
      rect: [33, 42, 225, 135], radii: [4.5, 7.5, 10.5, 13.5], gradient: [1, 0, 0.25, 0.75], clip,
      fill: [0x10, 0x20, 0x30, 0xc0], fill_to: [0xa1, 0xb2, 0xc3, 0xd4], border_color: [0x40, 0x50, 0x60, 0x70],
      border_width: 3, opacity: 0.5, blur: 0, clip_radius: 21, flags: 0b110,
    });
    expect(shadow).toEqual({
      rect: [37.5, 49.5, 228, 138], radii: [6, 9, 12, 15], gradient: [0, 0, 0, 0], clip,
      fill: [0x0a, 0x14, 0x1e, 0x80], fill_to: [0, 0, 0, 0], border_color: [0, 0, 0, 0],
      border_width: 0, opacity: 0.5, blur: 7.5, clip_radius: 21, flags: 0b101,
    });
    expect(scene.glyphs).toHaveLength(2);

    for (const glyph of scene.glyphs) {
      const [x, y, width, height] = glyph.rect;
      const [u, v, across, down] = glyph.uv;
      const [left, top] = [u * scene.atlas.side, v * scene.atlas.side];
      const rows = Array.from({ length: height }, (_, row) => scene.atlas.pixels.subarray((top + row) * scene.atlas.side + left, (top + row) * scene.atlas.side + left + width));

      expect({ clip: glyph.clip, color: glyph.color, opacity: glyph.opacity, clip_radius: glyph.clip_radius, flags: glyph.flags }).toEqual({ clip, color: [0xe0, 0xd0, 0xc0, 0xb0], opacity: 0.75, clip_radius: 21, flags: 0b100 });
      expect([across * scene.atlas.side, down * scene.atlas.side]).toEqual([width, height]);
      expect([x, y, left, top].every((value) => Number.isInteger(value))).toBeTrue();
      expect(x).toBeGreaterThanOrEqual(45);
      expect(y).toBeGreaterThanOrEqual(60);
      expect(rows.some((row) => row.some((coverage) => coverage > 0))).toBeTrue();
    }

    expect(scene.glyphs[0]?.uv).not.toEqual(scene.glyphs[1]?.uv);
  }, TIMEOUT_MS);

  test("[scene-on-demand] without scene no file appears, and the picture is the same with it", async () => {
    const folder = resolve(DIRECTORY, "on-demand");

    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true });
    const child = Bun.spawn([resolve(binary("scx-app", DEFAULT_BACKEND)), "--drive", "--bundle", resolve(FIELDS)], { cwd: folder, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    const reader = child.stdout.getReader();

    const reply = async (input: string) => {
      void child.stdin.write(input);
      void child.stdin.flush();
      let text = "";

      while (!text.includes("\n")) {
        const chunk = await reader.read();

        if (chunk.done) throw new Error("scx-app ended while a reply was awaited");
        text += new TextDecoder().decode(chunk.value);
      }

      return parse(text)[0];
    };

    const without = await reply(snapStep({}));
    const after = readdirSync(folder);
    const withScene = await reply(snapStep({ scene: "frame.scene" }));

    void child.stdin.end();
    await child.exited;
    expect(after).toEqual([]);
    expect(without?.scene).toBeUndefined();
    expect(readdirSync(folder)).toEqual(["frame.scene"]);
    expect(withScene?.sha256).toBe(without?.sha256);
  }, TIMEOUT_MS);

  test("[scene-unwritable] a path that cannot be written and a field that is no path are error lines, and nothing is left", async () => {
    const folder = join(DIRECTORY, "unwritable");
    const taken = join(folder, "a-folder");

    rmSync(folder, { recursive: true, force: true });
    mkdirSync(taken, { recursive: true });
    const run = await drive(hello, [join(folder, "no-such-folder", "a.scene"), taken, 1, ""].map((scene) => snapStep({ scene })).join("") + snapStep({}));

    expect(run.code).toBe(1);
    expect(run.lines.map((line) => line.type)).toEqual(["error", "error", "error", "error", "snap"]);
    expect(String(run.lines[0]?.message)).toContain("no-such-folder");
    expect(String(run.lines[1]?.message)).toContain("a-folder");
    expect(String(run.lines[2]?.message)).toContain('"scene"');
    expect(String(run.lines[3]?.message)).toContain('"scene"');
    expect(readdirSync(folder)).toEqual(["a-folder"]);
    expect(readdirSync(taken)).toEqual([]);
  }, TIMEOUT_MS);

  test("[scene-stale] a failed snap leaves no scene of an earlier one", async () => {
    const path = join(DIRECTORY, "stale.scene");

    writeFileSync(path, "an earlier run's scene");
    const run = await drive(hello, snapStep({ scene: path }), { SCX_GPU_ADAPTER: "none" });

    expect(run.code).toBe(1);
    expect(existsSync(path)).toBeFalse();
  }, TIMEOUT_MS);

  test("[scene-gen] scx-gen writes a scene, here one with a box and no glyph", async () => {
    const spec = join(DIRECTORY, "scene-gen.json");
    const path = join(DIRECTORY, "gen.scene");

    writeFileSync(spec, JSON.stringify({ nodes: [{ parent: -1, kind: "View", props: [{ prop: "widthPercent", bits: 0x42_c8_00_00 }, { prop: "heightPercent", bits: 0x42_c8_00_00 }, { prop: "fill", bits: 0x11_22_33_ff }] }] }));
    const child = Bun.spawn([binary("scx-gen", DEFAULT_BACKEND), "--drive"], { stdin: "pipe", stdout: "pipe", stderr: "pipe", env: { ...process.env, SCX_GEN_SPEC: spec } });

    void child.stdin.write(snapStep({ scene: path }));
    void child.stdin.end();
    const [out, err, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);

    expect([code, parse(out)[0]?.type, err]).toEqual([0, "snap", expect.any(String)]);
    const scene = sceneAt(path);

    expect(scene.rects.map((rect) => rect.fill)).toEqual([[0x11, 0x22, 0x33, 0xff]]);
    expect(scene.glyphs).toEqual([]);
    expect(parse(out)[0]?.scene).toEqual({ rects: 1, glyphs: 0, runs: 1 });
  }, TIMEOUT_MS);
});
