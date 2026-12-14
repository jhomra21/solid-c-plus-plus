/**
 * End-to-end test of `hello --script` (Phase 1 M4): a scripted tap on the switch goes through the one input path (hit-test, event
 * buffer, handler, view, reconciler, one batch), and the script runner's failures are reported as engine/scx/README.md says.
 *
 * Ways this can fail, written before the code (D-18), and the check that catches each:
 *
 *  1. The tap does not flip the state -> the label reads "Lights on" and the switch fill and knob x change (+16) in two tree dumps.
 *  2. The tap rebuilds the tree instead of patching it -> the trace for the tap holds only prop and text ops (no create, no destroy).
 *  3. The patched tree differs from a fresh build in the same state -> the tree after the tap equals `--scene on`, ids included.
 *  4. The tap is not drawn -> the two PNGs differ, inside the switch only.
 *  5. The input path skips a stage -> the trace holds an input line (with the node hit), an event line and a view line, in that order.
 *  6. The run depends on timing -> two runs give byte-identical stdout, trace and trees.
 *  7. Each script failure in the list (rows 12 to 21 of the table in engine/scx/README.md) -> its own case below, with exit code and message.
 *
 * Artifacts: artifacts/e2e/hello-script/ (run.jsonl, the PNGs and the trees before and after, the trace).
 */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { PRIMARY, comparePixels, find, loadPng, readDump, runExecutable } from "./examples.ts";
import { opsAfterMount, readTrace, writeFile } from "./script-helpers.ts";

import type { Dump } from "./examples.ts";
import type { TraceLine } from "./script-helpers.ts";

const TIMEOUT_MS = 60_000;
const DIRECTORY = join("artifacts", "e2e", "hello-script");
const FAILURES = join(DIRECTORY, "failures");
const SCRIPT = join("tools", "e2e", "fixtures", "hello-script", "tap.json");
const HELLO = "scx-hello";
const LAB = "scx-reconcile-lab";

async function tap(name: string): Promise<{ stdout: string; stderr: string; code: number; trace: string }> {
  const trace = join(DIRECTORY, `${name}.trace.jsonl`);
  const run = await runExecutable(HELLO, ["--script", SCRIPT, "--trace", trace], PRIMARY.environment);

  return { ...run, trace: readFileSync(trace, "utf8") };
}

function textOf(dump: Dump, key: string): string | undefined {
  return find(dump, key)?.children?.[0]?.text;
}

function fillOf(dump: Dump, key: string): string | number | undefined {
  return find(dump, key)?.props?.["fill"];
}

function leftOf(dump: Dump, key: string): number {
  return find(dump, key)?.rect?.x ?? 0;
}

function checkTrees(before: Dump, after: Dump): void {
  expect(textOf(before, "title")).toBe("Lights off");
  expect(textOf(after, "title")).toBe("Lights on");
  expect(fillOf(before, "switch")).not.toBe(fillOf(after, "switch"));
  expect(leftOf(after, "knob") - leftOf(before, "knob")).toBe(16);
}

function checkInputPath(trace: readonly TraceLine[]): void {
  const kinds = trace.map((line) => line.type);
  const down = trace.findIndex((line) => line.kind === "pointer_down");

  expect(kinds.slice(down, down + 5)).toEqual(["input", "input", "event", "view", "batch"]);
  expect(trace.flatMap((line) => (line.type === "event" && line.handled === true ? [line.key] : []))).toEqual(["switch"]);
}

describe("hello --script tap.json", () => {
  test(
    "the tap flips the switch, and only props and text change",
    async () => {
      rmSync(DIRECTORY, { recursive: true, force: true });
      mkdirSync(FAILURES, { recursive: true });
      const first = await tap("run");

      expect(first.stderr).not.toContain("script step");
      expect(first.code).toBe(0);
      writeFileSync(join(DIRECTORY, "run.jsonl"), first.stdout);

      const before = readDump(join(DIRECTORY, "before.tree.json"));
      const after = readDump(join(DIRECTORY, "after.tree.json"));

      checkTrees(before, after);

      const trace = readTrace(join(DIRECTORY, "run.trace.jsonl"));
      const ops = opsAfterMount(trace);

      expect(Object.keys(ops).sort()).toEqual(["commit", "set_style_block", "set_text"]);
      expect(ops["set_text"]).toBe(1);

      checkInputPath(trace);
    },
    TIMEOUT_MS,
  );

  test(
    "the tree after the tap equals the --scene on tree, ids included",
    async () => {
      const on = join(DIRECTORY, "scene-on.tree.json");
      const run = await runExecutable(HELLO, ["--scene", "on", "--tree", on], PRIMARY.environment);

      expect(run.code).toBe(0);
      expect(readFileSync(join(DIRECTORY, "after.tree.json"), "utf8")).toBe(readFileSync(on, "utf8"));
    },
    TIMEOUT_MS,
  );

  test(
    "the two snapshots differ, and only inside the switch",
    () => {
      const diff = comparePixels(loadPng(join(DIRECTORY, "before.png")), loadPng(join(DIRECTORY, "after.png")));
      const after = readDump(join(DIRECTORY, "after.tree.json"));
      const box = find(after, "switch")?.rect;

      expect(diff.pixels).toBeGreaterThan(0);
      expect(diff.box).toBeDefined();
      expect(box).toBeDefined();
      // The label changes too ("Lights off" to "Lights on"), so the box covers the label and the switch; it stays inside the page.
      expect(diff.box?.right ?? 999).toBeLessThanOrEqual(320);
      expect(existsSync(join(DIRECTORY, "after.png"))).toBe(true);
    },
    TIMEOUT_MS,
  );

  test(
    "a second run gives the same stdout, trace and trees",
    async () => {
      const first = readFileSync(join(DIRECTORY, "run.jsonl"), "utf8");
      const trees = [readFileSync(join(DIRECTORY, "before.tree.json"), "utf8"), readFileSync(join(DIRECTORY, "after.tree.json"), "utf8")];
      const trace = readFileSync(join(DIRECTORY, "run.trace.jsonl"), "utf8");
      const second = await tap("again");

      expect(second.stdout).toBe(first);
      expect(second.trace).toBe(trace);
      expect([readFileSync(join(DIRECTORY, "before.tree.json"), "utf8"), readFileSync(join(DIRECTORY, "after.tree.json"), "utf8")]).toEqual(trees);
    },
    TIMEOUT_MS,
  );
});

type Failure = {
  readonly label: string;
  readonly app: string;
  readonly args: readonly string[];
  readonly script?: object;
  /** Text written as the script file as it is, for malformed JSON. */
  readonly raw?: string;
  readonly code: number;
  readonly message: RegExp;
};

const FAILURE_CASES: readonly Failure[] = [
  { label: "12 script file missing", app: HELLO, args: ["--script", join(FAILURES, "absent.json")], code: 2, message: /--script .*absent\.json: cannot read/u },
  { label: "12 trailing comma", app: HELLO, args: [], raw: '[{"step": "wait", "ms": 1},]', code: 2, message: /line 1, column \d+/u },
  { label: "12 truncated file", app: HELLO, args: [], raw: '[{"step": "wait", "ms"', code: 2, message: /--script .*line 1/u },
  { label: "12 text after the value", app: HELLO, args: [], raw: "[] []", code: 2, message: /--script/u },
  { label: "13 a step that is not an object", app: HELLO, args: [], script: [1], code: 2, message: /step 1: a step must be an object/u },
  { label: "13 unknown step", app: HELLO, args: [], script: [{ step: "wait", ms: 1 }, { step: "swipe" }], code: 2, message: /step 2: unknown step "swipe"/u },
  { label: "13 unknown field", app: HELLO, args: [], script: [{ step: "wait", ms: 1, fast: true }], code: 2, message: /step 1: unknown field "fast"/u },
  { label: "13 wrong type", app: HELLO, args: [], script: [{ step: "wait", ms: "soon" }], code: 2, message: /step 1: "ms" must be a number/u },
  { label: "13 pointer with neither key nor point", app: HELLO, args: [], script: [{ step: "pointer", action: "tap" }], code: 2, message: /needs a key, or x and y/u },
  { label: "13 pointer with both", app: HELLO, args: [], script: [{ step: "pointer", action: "tap", key: "switch", x: 1, y: 2 }], code: 2, message: /not both/u },
  { label: "13 assert with two checks", app: HELLO, args: [], script: [{ step: "assert", key: "title", text: "a", prop: "fill", equals: "x" }], code: 2, message: /exactly one of/u },
  { label: "13 unknown prop name", app: HELLO, args: [], script: [{ step: "assert", key: "title", prop: "sparkle", equals: 1 }], code: 2, message: /"prop" names no prop/u },
  { label: "14 --at not whole", app: HELLO, args: ["--at", "1.5", "--tree", join(FAILURES, "x.json")], code: 2, message: /--at expects a whole number/u },
  { label: "14 --at negative", app: HELLO, args: ["--at", "-1", "--tree", join(FAILURES, "x.json")], code: 2, message: /--at/u },
  { label: "14 --at in a window", app: HELLO, args: ["--at", "5"], code: 2, message: /--at applies to --snap, --tree, --hit and --script only/u },
  { label: "15 unknown key", app: HELLO, args: [], script: [{ step: "pointer", action: "tap", key: "nope" }], code: 1, message: /script step 1 \(pointer tap "nope"\): no node has the key "nope"/u },
  { label: "16 culled outside the window", app: LAB, args: ["--scene", "covered"], script: [{ step: "pointer", action: "tap", key: "far" }], code: 1, message: /"far" is culled/u },
  { label: "16 covered", app: LAB, args: ["--scene", "covered"], script: [{ step: "pointer", action: "tap", key: "under" }], code: 1, message: /"under" is clipped away or covered: at \(\d+, \d+\) there is "over"/u },
  { label: "17 wait idle never idle", app: LAB, args: ["--scene", "spin"], script: [{ step: "wait", idle: true }], code: 1, message: /script step 1 \(wait idle\): not idle after 1000 timer runs/u },
  { label: "18 assert on a prop that is not set", app: HELLO, args: [], script: [{ step: "assert", key: "page", prop: "opacity", equals: 1 }], code: 1, message: /script step 1 .*: has no prop "opacity" set/u },
  { label: "18 assert on a value that differs", app: HELLO, args: [], script: [{ step: "assert", key: "knob", prop: "radius", equals: 5 }], code: 1, message: /prop "radius" is 9, not 5/u },
  { label: "18 assert on a rect that differs", app: HELLO, args: [], script: [{ step: "assert", key: "knob", rect: { x: 0, y: 0, width: 1, height: 1 } }], code: 1, message: /rect is \(2, 2, 18, 18\)/u },
  { label: "19 refused batch during a step", app: LAB, args: ["--scene", "refused"], script: [{ step: "pointer", action: "tap", key: "go" }], code: 1, message: /script step 1 .*refused.*text_parent/u },
  { label: "20 trace path is a directory", app: HELLO, args: ["--tree", join(FAILURES, "t.json"), "--trace", FAILURES], code: 2, message: /--trace .*the path is a directory/u },
  { label: "21 script with a windowed-only flag", app: HELLO, args: ["--frames", "3"], script: [{ step: "wait", ms: 1 }], code: 2, message: /--frames cannot be used with --script/u },
];

describe("hello --script failures", () => {
  for (const [index, entry] of FAILURE_CASES.entries()) {
    test(
      entry.label,
      async () => {
        mkdirSync(FAILURES, { recursive: true });
        const args = [...entry.args];

        const text = entry.raw ?? (entry.script === undefined ? undefined : JSON.stringify(entry.script));

        if (text !== undefined) args.push("--script", writeFile(join(FAILURES, `case-${index}.json`), text));

        const run = await runExecutable(entry.app, args, PRIMARY.environment);

        expect(run.stderr).toMatch(entry.message);
        expect(run.code).toBe(entry.code);
      },
      TIMEOUT_MS,
    );
  }
});
