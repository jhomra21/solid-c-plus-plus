/**
 * End-to-end test of examples/hello-solid: hello-tree written in Solid 2, bundled to one script and
 * run on V8 inside a native executable, against its C++ twin (examples/hello-tree).
 *
 * Ways this can fail, written before the code (D-18), and the check that catches each:
 *
 *  1. The Solid app builds a different tree than the C++ builder (a prop mapped wrong, an element out
 *     of order, a marker sent to the engine) -> --tree dumps are equal once node ids are removed.
 *     Ids differ on purpose: the builder makes a node's children before it inserts the node, Solid's
 *     compiled templates make the element first, so the same 18 nodes are created in another order.
 *  2. The pictures differ (a color, a radius, a font size lost on the way) -> --snap PNGs are
 *     byte-identical to hello-tree's, on the hardware adapter and on WARP, at 1x and 2x.
 *  3. The reactive update changes more or less than it should (an effect that re-creates nodes, a
 *     style written whole) -> after scxApp.update() the trees differ in exactly the badge, its label
 *     and the label's text node, and nothing else.
 *  4. The update is applied to the tree but never drawn -> the second PNG differs from the first
 *     inside the badge's rectangle only, and the badge is the new color.
 *  5. The update reaches the tree by some other path than ops (a timer, a direct write) -> the host
 *     calls the function between two frames with no timer in the bundle, and the trees above change;
 *     the only way into the tree is the op buffer, so there is no other path to find.
 *  6. JS fails and the app dies or the tree is left half changed: a function that throws, a batch the
 *     decoder refuses, an unhandled promise rejection, a bundle that throws while loading -> each is
 *     reported as one JSON line on stderr with its stage, the exit code is 1 (not a crash), and the
 *     PNG and tree after it equal the ones before.
 *  7. A small op buffer breaks the writer's chunking (--op-words 64 forces flushes) -> same tree and
 *     same pixels as the default buffer.
 *  8. The bundle is missing -> a message that names it and a non-zero exit, no crash.
 *  9. The windowed path breaks -> a run of five frames exits 0, with and without the update.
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
  find,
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
const ARTIFACT_ROOT = join("artifacts", "e2e", "hello-solid");
const FIXTURES = join("tools", "e2e", "fixtures", "failing");
const SIZE = "640x400";
const BADGE = { x: 150, y: 100, width: 56, height: 28 } as const;
const PURPLE = [0x8b, 0x5c, 0xf6, 255] as const;
const RED = [0xef, 0x44, 0x44, 255] as const;


/** Every case runs once per backend the machine has (D-26): V8, and JavaScriptCore on macOS, each with the V8 startup snapshot and without it (D-46). Outputs sit in artifacts/e2e/hello-solid/<backend>/<startup mode>/. */
describe.each(BACKENDS.flatMap((backend) => startupModes(backend).map((mode) => [`${backend.name}, startup ${mode}`, backend, mode] as const)))("on %s", (_label, backend: Backend, mode: StartupMode) => {
  const ARTIFACT_DIR = join(ARTIFACT_ROOT, backend.name, mode);

  const runApp = (name: string, args: readonly string[], environment: Readonly<Record<string, string>> = {}) =>
    runExecutable(name, args, { ...startupEnvironment(mode), ...environment }, undefined, backend);

  ensureDirectory(ARTIFACT_DIR);

  type Shot = { readonly run: Run; readonly png: string; readonly tree: string; readonly afterPng: string; readonly afterTree: string };

  const shots = new Map<string, Promise<Shot>>();

  /** hello-solid at this adapter and scale, with the update between two frames. Cached per name. */
  function solid(scenario: Scenario, scale: number, extra: readonly string[] = [], suffix = "", bundle?: string): Promise<Shot> {
    const stem = join(ARTIFACT_DIR, `${PLATFORM}-${scenario.slug}-${scale}x${suffix}`);
    const cached = shots.get(stem);

    if (cached !== undefined) return cached;

    const made = (async (): Promise<Shot> => {
      const shot = { png: `${stem}.png`, tree: `${stem}.tree.json`, afterPng: `${stem}-after.png`, afterTree: `${stem}-after.tree.json` };

      const args = [
        "--snap", shot.png, "--tree", shot.tree, "--after-snap", shot.afterPng, "--after-tree", shot.afterTree,
        "--size", SIZE, "--scale", String(scale), ...(bundle === undefined ? [] : ["--bundle", bundle]), ...extra,
      ];

      const run = await runApp("scx-hello-solid", args, scenario.environment);

      console.log(`[${stem}] ${adapterLine(run.stderr)}`);

      return { run, ...shot };
    })();

    shots.set(stem, made);

    return made;
  }

  /** The C++ twin's picture and tree. */
  const twins = new Map<string, Promise<{ png: string; tree: string; run: Run }>>();

  function twin(scenario: Scenario, scale: number): Promise<{ png: string; tree: string; run: Run }> {
    const stem = join(ARTIFACT_DIR, `${PLATFORM}-${scenario.slug}-${scale}x-twin`);
    const cached = twins.get(stem);

    if (cached !== undefined) return cached;

    const made = (async () => {
      const png = `${stem}.png`;
      const tree = `${stem}.tree.json`;
      const run = await runApp("scx-hello-tree", ["--snap", png, "--tree", tree, "--size", SIZE, "--scale", String(scale)], scenario.environment);

      return { png, tree, run };
    })();

    twins.set(stem, made);

    return made;
  }

  describe.each(SCENARIOS.map((scenario) => [scenario.label, scenario] as const))("hello-solid on the %s", (_label, scenario) => {
    describe.each([1, 2])("at %ix", (scale) => {
      test("runs and exits 0, with no JS error and no GPU error", async () => {
        const { run } = await solid(scenario, scale);

        expect(run.stderr).not.toContain('"type":"error"');
        expect(run.stderr).not.toContain("GPU error");
        expect(run.code).toBe(0);
      }, TIMEOUT_MS);

      test("the tree equals hello-tree's tree with ids removed", async () => {
        const ours = await solid(scenario, scale);
        const theirs = await twin(scenario, scale);

        expect(theirs.run.code).toBe(0);
        expect(withoutIds(readText(ours.tree))).toBe(withoutIds(readText(theirs.tree)));
      }, TIMEOUT_MS);

      test("the picture is byte-identical to hello-tree's", async () => {
        const ours = await solid(scenario, scale);
        const theirs = await twin(scenario, scale);
        const difference = comparePixels(loadPng(ours.png), loadPng(theirs.png));

        expect(difference.bytes).toBe(0);
      }, TIMEOUT_MS);

      test("the update changes exactly the badge, its label and the label's text", async () => {
        const shot = await solid(scenario, scale);
        const before = readDump(shot.tree);
        const after = readDump(shot.afterTree);

        expect(changedNodes(before, after)).toEqual(["view:badge#15", "text#16", "text_node#17"]);
        expect(find(after, "badge")?.props?.["fill"]).toBe("#8b5cf6ff");
        expect(find(before, "badge")?.props?.["fill"]).toBe("#ef4444ff");
        const label = find(after, "badge")?.children?.[0]?.children?.[0];

        expect(label?.text).toBe("x1");
      }, TIMEOUT_MS);

      test("the second picture differs from the first inside the badge only, and the badge is purple", async () => {
        const shot = await solid(scenario, scale);
        const first = loadPng(shot.png);
        const second = loadPng(shot.afterPng);
        const difference = comparePixels(first, second);
        const box = difference.box;

        expect(box).toBeDefined();
        expect(box?.left ?? 0).toBeGreaterThanOrEqual(Math.floor(BADGE.x * scale));
        expect(box?.top ?? 0).toBeGreaterThanOrEqual(Math.floor(BADGE.y * scale));
        expect(box?.right ?? 0).toBeLessThan(Math.ceil((BADGE.x + BADGE.width) * scale));
        expect(box?.bottom ?? 0).toBeLessThan(Math.ceil((BADGE.y + BADGE.height) * scale));
        // The left cap of the badge, where no glyph lands.
        const probe: readonly [number, number] = [Math.floor(153 * scale), Math.floor(114 * scale)];

        expect(pixelAt(first, ...probe)).toEqual(RED);
        expect(pixelAt(second, ...probe)).toEqual(PURPLE);
      }, TIMEOUT_MS);
    });

    test("a 64 word op buffer flushes chunks and changes nothing", async () => {
      const plain = await solid(scenario, 1);
      const chunked = await solid(scenario, 1, ["--op-words", "64"], "-chunked");

      expect(chunked.run.code).toBe(0);
      expect(readText(chunked.tree)).toBe(readText(plain.tree));
      expect(readText(chunked.afterTree)).toBe(readText(plain.afterTree));
      expect(comparePixels(loadPng(chunked.png), loadPng(plain.png)).bytes).toBe(0);
      expect(comparePixels(loadPng(chunked.afterPng), loadPng(plain.afterPng)).bytes).toBe(0);
    }, TIMEOUT_MS);
  });

  describe("hello-solid when the JS fails", () => {
    const scenario = PRIMARY;

    const cases = [
      { name: "throws", fixture: "throws.tsx", stage: "call:scxApp.update", kind: "js_error", message: "update failed on purpose" },
      { name: "bad-op", fixture: "bad-op.tsx", stage: "apply", kind: "rejected", message: "the id is 0 or its slot is out of range" },
      { name: "rejection", fixture: "rejection.tsx", stage: "microtasks", kind: "js_error", message: "a promise nobody handles" },
    ] as const;

    for (const entry of cases) {
      test(`[${entry.name}] is reported, the exit is 1, and the previous tree and picture survive`, async () => {
        const bundle = join(ARTIFACT_DIR, `${entry.name}.js`);

        await bundleApp(join(FIXTURES, entry.fixture), bundle);
        const shot = await solid(scenario, 1, [], `-${entry.name}`, bundle);
        const errors = shot.run.stderr.split(/\r?\n/u).filter((line) => line.startsWith('{"type":"error"'));

        expect(shot.run.code).toBe(1);
        expect(errors.length).toBeGreaterThanOrEqual(1);
        expect(errors[0]).toContain(`"kind":"${entry.kind}"`);
        expect(errors[0]).toContain(`"stage":"${entry.stage}"`);
        expect(errors[0]).toContain(entry.message);
        expect(readText(shot.afterTree)).toBe(readText(shot.tree));
        expect(comparePixels(loadPng(shot.afterPng), loadPng(shot.png)).bytes).toBe(0);
        // The scene it drew first is there: the fixture's blue page.
        expect(pixelAt(loadPng(shot.png), 5, 390)).toEqual([0x33, 0x66, 0x99, 255]);
      }, TIMEOUT_MS);
    }

    test("[throws-at-load] a bundle that throws while loading is reported and what it rendered first is drawn", async () => {
      const bundle = join(ARTIFACT_DIR, "throws-at-load.js");

      await bundleApp(join(FIXTURES, "throws-at-load.tsx"), bundle);
      const shot = await solid(scenario, 1, [], "-throws-at-load", bundle);

      expect(shot.run.code).toBe(1);
      expect(shot.run.stderr).toContain('"stage":"load"');
      expect(shot.run.stderr).toContain("the bundle threw while loading");
      expect(pixelAt(loadPng(shot.png), 5, 390)).toEqual([0x33, 0x66, 0x99, 255]);
    }, TIMEOUT_MS);

    test("a missing bundle names the file and exits non-zero", async () => {
      const run = await runApp("scx-hello-solid", ["--bundle", join(ARTIFACT_DIR, "no-such-bundle.js"), "--tree", join(ARTIFACT_DIR, "missing.tree.json")]);

      expect(run.code).not.toBe(0);
      expect(run.stderr).toContain("no-such-bundle.js");
    }, TIMEOUT_MS);
  });

  describe("hello-solid windowed", () => {
    test("draws five frames in a real window and exits 0", async () => {
      const run = await runApp("scx-hello-solid", ["--frames", "5"]);

      expect(run.stderr).not.toContain("GPU error");
      expect(run.stderr).not.toContain('"type":"error"');
      expect(run.code).toBe(0);
    }, TIMEOUT_MS);

    test("the update between frames is drawn too", async () => {
      const run = await runApp("scx-hello-solid", ["--frames", "6", "--update-after-frames", "2"]);

      expect(run.stderr).not.toContain('"type":"error"');
      expect(run.code).toBe(0);
    }, TIMEOUT_MS);
  });
});
