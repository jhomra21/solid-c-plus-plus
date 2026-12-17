/**
 * End-to-end test of examples/hello's Solid twin (scx-hello-solid): Rune's hello example written in Solid 2 from @scx/primitives
 * and @scx/tokens (Phase 2 M4, P2), against its C++ twin scx-hello (which tools/e2e/hello.test.ts holds to Rune's own captures).
 * The failure list for the primitives and the fixtures is in primitives.test.ts; this file runs the twin comparison and the tap.
 *
 * Ways this can fail, written before the code (D-18), and the check that catches each:
 *
 *  1. The Solid app builds a different tree than the C++ scene (a prop, a style or an order) -> --tree dumps equal the twin's once node
 *     ids are removed (the two create the same nodes in another order, so the ids differ; see cards-solid.test.ts), for both scenes.
 *  2. The pictures differ -> --snap PNGs are byte-identical to the twin's, on the hardware adapter and on WARP, at 1x and 2x, for both
 *     scenes.
 *  3. The switch does not flip through the event path -> Phase 1's tap.json (unchanged) runs against scx-hello-solid: the label, the
 *     fill and the knob (+16) change through onPress, the Solid hello has no scxApp global, and the tree after the tap equals the
 *     --scene on tree with ids stripped.
 *  4. The tap rewrites more than the C++ reconciler does -> the trace of the tap holds prop and text ops and commits only, and their
 *     number is at most the ops the C++ twin's trace shows for the same tap.
 *  5. The tap is not drawn -> the two script PNGs differ, and the one after equals the twin's --scene on picture.
 *  6. The first window frame differs from the twin's -> the --window-snap PNGs are compared pixel for pixel.
 *  7. The bundle is missing -> a message that names it and a non-zero exit.
 *
 * The cases that fail JS on purpose and the draw-on-demand cases run on examples/cards (cards-solid.test.ts), the Solid twin that keeps
 * scxApp.update. Outputs sit in artifacts/e2e/hello-solid/<backend>/.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { BACKENDS } from "./js.ts";
import { PLATFORM, PRIMARY, SCENARIOS, adapterLine, comparePixels, ensureDirectory, find, loadPng, readDump, readText, runExecutable, withoutIds } from "./examples.ts";
import { readTrace } from "./script-helpers.ts";

import type { Backend } from "./js.ts";
import type { Dump, Run, Scenario } from "./examples.ts";
import type { TraceLine } from "./script-helpers.ts";

const TIMEOUT_MS = 90_000;
const ARTIFACT_ROOT = join("artifacts", "e2e", "hello-solid");
const TAP = join("tools", "e2e", "fixtures", "hello-script", "tap.json");
const APP_SOURCE = join("examples", "hello", "app.tsx");

/** The ops of every applied batch the trace holds, summed by name. A JS app's mount is not traced, so this is the change after it. */
function opsOf(trace: readonly TraceLine[]) {
  const entries = trace.flatMap((line) => (line.type === "batch" && line.status === "applied" ? Object.entries(line.ops ?? {}) : []));
  const names = [...new Set(entries.map(([name]) => name))];

  return Object.fromEntries(names.map((name) => [name, entries.filter(([other]) => other === name).reduce((sum, [, n]) => sum + n, 0)]));
}

function textOf(dump: Dump, key: string): string | undefined {
  return find(dump, key)?.children?.[0]?.text;
}

function leftOf(dump: Dump, key: string): number {
  return find(dump, key)?.rect?.x ?? 0;
}

function count(ops: Readonly<Record<string, number>>): number {
  return Object.entries(ops).reduce((sum, [name, n]) => sum + (name === "commit" ? 0 : n), 0);
}

describe.each(BACKENDS.map((backend) => [backend.name, backend] as const))("on %s", (_label, backend: Backend) => {
  const ARTIFACT_DIR = join(ARTIFACT_ROOT, backend.name);

  const runApp = (name: string, args: readonly string[], environment: Readonly<Record<string, string>> = {}) =>
    runExecutable(name, args, environment, undefined, backend);

  ensureDirectory(ARTIFACT_DIR);

  type Shot = { readonly run: Run; readonly png: string; readonly tree: string };

  const shots = new Map<string, Promise<Shot>>();

  /** One snapshot of `executable`, cached so each (scenario, scene, scale) runs once. */
  function shoot(executable: string, scenario: Scenario, scene: "off" | "on", scale: number): Promise<Shot> {
    const stem = join(ARTIFACT_DIR, `${PLATFORM}-${scenario.slug}-${scene}-${scale}x-${executable === "scx-hello" ? "cpp" : "solid"}`);
    const cached = shots.get(stem);

    if (cached !== undefined) return cached;

    const made = (async (): Promise<Shot> => {
      const shot = { png: `${stem}.png`, tree: `${stem}.tree.json` };
      const run = await runApp(executable, ["--scene", scene, "--scale", String(scale), "--snap", shot.png, "--tree", shot.tree], scenario.environment);

      console.log(`[${stem}] ${adapterLine(run.stderr)}`);

      return { run, ...shot };
    })();

    shots.set(stem, made);

    return made;
  }

  describe.each(SCENARIOS.map((scenario) => [scenario.label, scenario] as const))("hello-solid on the %s", (_label, scenario) => {
    describe.each([1, 2])("at %ix", (scale) => {
      for (const scene of ["off", "on"] as const) {
        test(`${scene}: runs clean, and the tree and picture equal the twin's`, async () => {
          const ours = await shoot("scx-hello-solid", scenario, scene, scale);
          const theirs = await shoot("scx-hello", scenario, scene, scale);

          expect(ours.run.stderr).not.toContain('"type":"error"');
          expect(ours.run.stderr).not.toContain("GPU error");
          expect(ours.run.code).toBe(0);
          expect(theirs.run.code).toBe(0);
          expect(withoutIds(readText(ours.tree))).toBe(withoutIds(readText(theirs.tree)));
          expect(comparePixels(loadPng(ours.png), loadPng(theirs.png)).bytes).toBe(0);
        }, TIMEOUT_MS);
      }
    });
  });

  describe("the tap, through onPress", () => {
    const directory = join(ARTIFACT_DIR, "tap");
    const environment = PRIMARY.environment;

    type Tapped = { readonly run: Run; readonly trace: readonly TraceLine[] };

    const taps = new Map<string, Promise<Tapped>>();

    /** tap.json writes its dumps and PNGs to artifacts/e2e/hello-script; they are copied next to this test's own output. */
    function tapped(executable: string, name: string): Promise<Tapped> {
      const cached = taps.get(name);

      if (cached !== undefined) return cached;

      const made = (async (): Promise<Tapped> => {
        ensureDirectory(directory);
        ensureDirectory(join("artifacts", "e2e", "hello-script"));
        const trace = join(directory, `${name}.trace.jsonl`);
        const run = await runApp(executable, ["--script", TAP, "--trace", trace], environment);

        for (const file of ["before.tree.json", "after.tree.json", "before.png", "after.png"]) {
          await Bun.write(join(directory, `${name}-${file}`), Bun.file(join("artifacts", "e2e", "hello-script", file)));
        }

        return { run, trace: readTrace(trace) };
      })();

      taps.set(name, made);

      return made;
    }

    test("tap.json flips the Solid hello: the label, the fill and the knob change, with no scxApp in the app", async () => {
      const source = readFileSync(APP_SOURCE, "utf8");
      const { run } = await tapped("scx-hello-solid", "solid");

      expect(source).not.toContain("scxApp");
      expect(run.stderr).not.toContain("script step");
      expect(run.code).toBe(0);

      const before = readDump(join(directory, "solid-before.tree.json"));
      const after = readDump(join(directory, "solid-after.tree.json"));

      expect(textOf(before, "title")).toBe("Lights off");
      expect(textOf(after, "title")).toBe("Lights on");
      expect(find(after, "switch")?.props?.["fill"]).toBe("#4392f7ff");
      expect(leftOf(after, "knob") - leftOf(before, "knob")).toBe(16);
    }, TIMEOUT_MS);

    test("the tree after the tap equals the --scene on tree, and the picture equals the twin's", async () => {
      await tapped("scx-hello-solid", "solid");
      const on = await shoot("scx-hello", PRIMARY, "on", 1);
      const after = readText(join(directory, "solid-after.tree.json"));

      expect(withoutIds(after)).toBe(withoutIds(readText(on.tree)));
      expect(comparePixels(loadPng(join(directory, "solid-after.png")), loadPng(on.png)).bytes).toBe(0);
      expect(comparePixels(loadPng(join(directory, "solid-before.png")), loadPng(join(directory, "solid-after.png"))).pixels).toBeGreaterThan(100);
    }, TIMEOUT_MS);

    test("the tap writes prop and text ops only, and no more than the C++ reconciler does", async () => {
      const solid = await tapped("scx-hello-solid", "solid");
      const cpp = await tapped("scx-hello", "cpp");
      const ours = opsOf(solid.trace);
      // The C++ trace holds the mount's batch first; what the tap wrote is every batch after it.
      const theirs = opsOf(dropFirstBatch(cpp.trace));

      console.log(`ops after the tap: solid ${JSON.stringify(ours)}, c++ ${JSON.stringify(theirs)}`);
      Bun.write(join(directory, "ops.json"), JSON.stringify({ solid: ours, cpp: theirs }, null, 2));
      expect(Object.keys(ours).filter((name) => name !== "commit" && !name.startsWith("set_") && name !== "unset")).toEqual([]);
      expect(count(ours)).toBeGreaterThan(0);
      expect(count(ours)).toBeLessThanOrEqual(count(theirs));
      expect(ours["commit"]).toBe(1);
    }, TIMEOUT_MS);

    test("the input path runs in order: input, event, dispatch, and only the switch is pressed", async () => {
      const { trace } = await tapped("scx-hello-solid", "solid");
      const down = trace.findIndex((line) => line.kind === "pointer_down");

      expect(trace.slice(down, down + 4).map((line) => line.type)).toEqual(["input", "input", "event", "dispatch"]);
      expect(trace.flatMap((line) => (line.type === "event" ? [line.key] : []))).toEqual(["switch"]);
    }, TIMEOUT_MS);
  });

  describe("hello-solid in a window", () => {
    test("the first window frame equals the twin's, pixel for pixel", async () => {
      const ours = join(ARTIFACT_DIR, `${PLATFORM}-window-first-frame.png`);
      const theirs = join(ARTIFACT_DIR, `${PLATFORM}-window-first-frame-twin.png`);
      const solidRun = await runApp("scx-hello-solid", ["--scene", "on", "--window-snap", ours]);
      const twinRun = await runApp("scx-hello", ["--scene", "on", "--window-snap", theirs]);

      expect(solidRun.code).toBe(0);
      expect(twinRun.code).toBe(0);
      expect(comparePixels(loadPng(ours), loadPng(theirs)).bytes).toBe(0);
    }, TIMEOUT_MS);

    test("a missing bundle names the file and exits non-zero", async () => {
      const run = await runApp("scx-hello-solid", ["--bundle", join(ARTIFACT_DIR, "no-such-bundle.js"), "--snap", join(ARTIFACT_DIR, "missing.png")]);

      expect(run.code).not.toBe(0);
      expect(run.stderr).toContain("no-such-bundle.js");
    }, TIMEOUT_MS);
  });
});

function dropFirstBatch(trace: readonly TraceLine[]): readonly TraceLine[] {
  const first = trace.findIndex((line) => line.type === "batch");

  return trace.filter((_line, index) => index !== first);
}
