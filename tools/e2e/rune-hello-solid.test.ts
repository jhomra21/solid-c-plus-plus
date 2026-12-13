/**
 * End-to-end test of examples/rune-hello-solid: Rune's hello example written in Solid 2 on V8, against
 * its C++ twin examples/rune-hello (which tools/e2e/rune-hello.test.ts holds to Rune's own captures).
 *
 * Ways this can fail, written before the code (D-18), and the check that catches each:
 *
 *  1. The Solid app builds a different tree than the C++ scene (a prop, a style or an order) -> --tree
 *     dumps equal the twin's once node ids are removed (the two create the same nodes in another order,
 *     so the ids differ; see hello-solid.test.ts), for both scenes.
 *  2. The pictures differ -> --snap PNGs are byte-identical to the twin's, on the hardware adapter and
 *     on WARP, at 1x and 2x, for both scenes.
 *  3. The reactive update changes the wrong nodes -> from the off scene, scxApp.toggle() between two
 *     frames changes exactly the title, its text, the switch's fill and the knob's offset, and the
 *     result equals the twin's on scene in tree and in pixels (so the PNG shows the new state).
 *  4. The loop busy-draws, or never draws a change (D-40) -> an idle window draws one to three frames
 *     in 1.5 s; a toggle after 500 ms gives one or two more, the last showing the new state.
 *  5. JS fails mid-run: a function that throws, a batch the decoder refuses, an unhandled rejection ->
 *     one JSON error line on stderr with its stage, exit 1 (not a crash), the picture and tree after it
 *     equal the ones before. The window keeps drawing: the same failures run in a window finish with
 *     the first frame drawn and the error reported.
 *  6. The first window frame differs from the twin's -> the --window-snap PNGs are compared pixel for pixel.
 *  7. The bundle is missing -> a message that names it and a non-zero exit.
 */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { bundleApp } from "../../packages/solid/bundle.ts";

import {
  PLATFORM,
  PRIMARY,
  SCENARIOS,
  adapterLine,
  changedNodes,
  comparePixels,
  ensureDirectory,
  loadPng,
  readDump,
  readText,
  runExecutable,
  withoutIds,
} from "./examples.ts";
import { BACKENDS, startupEnvironment, startupModes } from "./js.ts";
import { pixelAt } from "./png.ts";

import type { Backend, StartupMode } from "./js.ts";
import type { Run, Scenario } from "./examples.ts";

const TIMEOUT_MS = 90_000;
const ARTIFACT_ROOT = join("artifacts", "e2e", "rune-hello-solid");
const FIXTURES = join("tools", "e2e", "fixtures", "failing");


/** Every case runs once per backend the machine has (D-26): V8, and JavaScriptCore on macOS, each with the V8 startup snapshot and without it (D-46). Outputs sit in artifacts/e2e/rune-hello-solid/<backend>/<startup mode>/. */
describe.each(BACKENDS.flatMap((backend) => startupModes(backend).map((mode) => [`${backend.name}, startup ${mode}`, backend, mode] as const)))("on %s", (_label, backend: Backend, mode: StartupMode) => {
  const ARTIFACT_DIR = join(ARTIFACT_ROOT, backend.name, mode);

  const runApp = (name: string, args: readonly string[], environment: Readonly<Record<string, string>> = {}) =>
    runExecutable(name, args, { ...startupEnvironment(mode), ...environment }, undefined, backend);

  ensureDirectory(ARTIFACT_DIR);

  type Shot = { readonly run: Run; readonly png: string; readonly tree: string; readonly afterPng: string; readonly afterTree: string };

  const shots = new Map<string, Promise<Shot>>();

  function solid(scenario: Scenario, scene: "off" | "on", scale: number, bundle?: string, suffix = ""): Promise<Shot> {
    const stem = join(ARTIFACT_DIR, `${PLATFORM}-${scenario.slug}-${scene}-${scale}x${suffix}`);
    const cached = shots.get(stem);

    if (cached !== undefined) return cached;

    const made = (async (): Promise<Shot> => {
      const shot = { png: `${stem}.png`, tree: `${stem}.tree.json`, afterPng: `${stem}-after.png`, afterTree: `${stem}-after.tree.json` };

      const args = [
        "--scene", scene, "--scale", String(scale),
        "--snap", shot.png, "--tree", shot.tree, "--after-snap", shot.afterPng, "--after-tree", shot.afterTree,
        ...(bundle === undefined ? [] : ["--bundle", bundle]),
      ];

      const run = await runApp("scx-rune-hello-solid", args, scenario.environment);

      console.log(`[${stem}] ${adapterLine(run.stderr)}`);

      return { run, ...shot };
    })();

    shots.set(stem, made);

    return made;
  }

  const twins = new Map<string, Promise<{ png: string; tree: string; run: Run }>>();

  function twin(scenario: Scenario, scene: "off" | "on", scale: number): Promise<{ png: string; tree: string; run: Run }> {
    const stem = join(ARTIFACT_DIR, `${PLATFORM}-${scenario.slug}-${scene}-${scale}x-twin`);
    const cached = twins.get(stem);

    if (cached !== undefined) return cached;

    const made = (async () => {
      const png = `${stem}.png`;
      const tree = `${stem}.tree.json`;
      const run = await runApp("scx-rune-hello", ["--scene", scene, "--scale", String(scale), "--snap", png, "--tree", tree], scenario.environment);

      return { png, tree, run };
    })();

    twins.set(stem, made);

    return made;
  }

  describe.each(SCENARIOS.map((scenario) => [scenario.label, scenario] as const))("rune-hello-solid on the %s", (_label, scenario) => {
    describe.each([1, 2])("at %ix", (scale) => {
      for (const scene of ["off", "on"] as const) {
        test(`${scene}: runs clean, and the tree and picture equal the twin's`, async () => {
          const ours = await solid(scenario, scene, scale);
          const theirs = await twin(scenario, scene, scale);

          expect(ours.run.stderr).not.toContain('"type":"error"');
          expect(ours.run.stderr).not.toContain("GPU error");
          expect(ours.run.code).toBe(0);
          expect(theirs.run.code).toBe(0);
          expect(withoutIds(readText(ours.tree))).toBe(withoutIds(readText(theirs.tree)));
          expect(comparePixels(loadPng(ours.png), loadPng(theirs.png)).bytes).toBe(0);
        }, TIMEOUT_MS);
      }

      test("the toggle changes the title, the switch and the knob, and ends equal to the twin's on scene", async () => {
        const ours = await solid(scenario, "off", scale);
        const on = await twin(scenario, "on", scale);

        expect(changedNodes(readDump(ours.tree), readDump(ours.afterTree))).toEqual(["text:title#2", "text_node#3", "view:switch#4", "view:knob#5"]);
        expect(withoutIds(readText(ours.afterTree))).toBe(withoutIds(readText(on.tree)));

        const after = loadPng(ours.afterPng);

        expect(comparePixels(after, loadPng(on.png)).bytes).toBe(0);
        // The picture really changed: the first and the second differ.
        expect(comparePixels(loadPng(ours.png), after).pixels).toBeGreaterThan(100);
      }, TIMEOUT_MS);
    });
  });

  describe("rune-hello-solid when the JS fails", () => {
    const scenario = PRIMARY;

    const cases = [
      { name: "throws", fixture: "throws.tsx", stage: "call:scxApp.toggle", kind: "js_error", message: "update failed on purpose" },
      { name: "bad-op", fixture: "bad-op.tsx", stage: "apply", kind: "rejected", message: "the id is 0 or its slot is out of range" },
      { name: "rejection", fixture: "rejection.tsx", stage: "microtasks", kind: "js_error", message: "a promise nobody handles" },
    ] as const;

    for (const entry of cases) {
      test(`[${entry.name}] offscreen: reported, exit 1, the previous tree and picture survive`, async () => {
        const bundle = join(ARTIFACT_DIR, `${entry.name}.js`);

        await bundleApp(join(FIXTURES, entry.fixture), bundle);
        const shot = await solid(scenario, "off", 1, bundle, `-${entry.name}`);
        const errors = shot.run.stderr.split(/\r?\n/u).filter((line) => line.startsWith('{"type":"error"'));

        expect(shot.run.code).toBe(1);
        expect(errors[0]).toContain(`"kind":"${entry.kind}"`);
        expect(errors[0]).toContain(`"stage":"${entry.stage}"`);
        expect(errors[0]).toContain(entry.message);
        expect(readText(shot.afterTree)).toBe(readText(shot.tree));
        expect(comparePixels(loadPng(shot.afterPng), loadPng(shot.png)).bytes).toBe(0);
        expect(pixelAt(loadPng(shot.png), 5, 195)).toEqual([0x33, 0x66, 0x99, 255]);
      }, TIMEOUT_MS);

      test(`[${entry.name}] in a window: the first frame is drawn, the error is reported, the process exits cleanly`, async () => {
        const bundle = join(ARTIFACT_DIR, `${entry.name}.js`);

        await bundleApp(join(FIXTURES, entry.fixture), bundle);
        const run = await runApp("scx-rune-hello-solid", ["--bundle", bundle, "--log-frames", "--toggle-after-ms", "300", "--exit-after-ms", "1200"]);

        expect(run.code).toBe(1);
        expect(run.stdout).toContain('"type":"frame"');
        expect(run.stderr).toContain(`"stage":"${entry.stage}"`);
        expect(run.stderr).not.toContain("GPU error");
      }, TIMEOUT_MS);
    }

    test("a missing bundle names the file and exits non-zero", async () => {
      const run = await runApp("scx-rune-hello-solid", ["--bundle", join(ARTIFACT_DIR, "no-such-bundle.js"), "--snap", join(ARTIFACT_DIR, "missing.png")]);

      expect(run.code).not.toBe(0);
      expect(run.stderr).toContain("no-such-bundle.js");
    }, TIMEOUT_MS);
  });

  type FrameLog = { readonly type: string; readonly on?: boolean };

  function frames(stdout: string): FrameLog[] {
    // SAFETY: the app prints exactly these JSON lines with --log-frames.
    return stdout.split(/\r?\n/u).filter((line) => line.startsWith("{")).map((line) => JSON.parse(line) as FrameLog);
  }

  describe("rune-hello-solid draws on demand", () => {
    test("an idle window draws a first frame and then nothing", async () => {
      const run = await runApp("scx-rune-hello-solid", ["--log-frames", "--exit-after-ms", "1500"]);
      const drawn = frames(run.stdout).filter((entry) => entry.type === "frame");

      expect(run.code).toBe(0);
      expect(drawn.length).toBeGreaterThanOrEqual(1);
      expect(drawn.length).toBeLessThanOrEqual(3);
    }, TIMEOUT_MS);

    test("a toggle between frames is drawn once, showing the new state, and the loop goes quiet", async () => {
      // Counted inside one run: a second, quiet process can get its own extra redraw from the window system.
      const toggled = await runApp("scx-rune-hello-solid", ["--log-frames", "--toggle-after-ms", "500", "--exit-after-ms", "1500"]);
      const drawn = frames(toggled.stdout).filter((entry) => entry.type === "frame");
      const firstOn = drawn.findIndex((entry) => entry.on === true);

      expect(toggled.code).toBe(0);
      expect(firstOn).toBeGreaterThan(0);
      expect(drawn.slice(firstOn).every((entry) => entry.on === true)).toBe(true);
      expect(drawn.length - firstOn).toBeLessThanOrEqual(2);
    }, TIMEOUT_MS);

    test("--frames N exits after N frames", async () => {
      const run = await runApp("scx-rune-hello-solid", ["--log-frames", "--frames", "5"]);

      expect(run.code).toBe(0);
      expect(frames(run.stdout).filter((entry) => entry.type === "frame").length).toBe(5);
    }, TIMEOUT_MS);

    test("the first window frame equals the twin's, pixel for pixel", async () => {
      const ours = join(ARTIFACT_DIR, `${PLATFORM}-window-first-frame.png`);
      const theirs = join(ARTIFACT_DIR, `${PLATFORM}-window-first-frame-twin.png`);
      const solidRun = await runApp("scx-rune-hello-solid", ["--scene", "on", "--window-snap", ours]);
      const twinRun = await runApp("scx-rune-hello", ["--scene", "on", "--window-snap", theirs]);

      expect(solidRun.code).toBe(0);
      expect(twinRun.code).toBe(0);
      expect(comparePixels(loadPng(ours), loadPng(theirs)).bytes).toBe(0);
    }, TIMEOUT_MS);
  });
});
