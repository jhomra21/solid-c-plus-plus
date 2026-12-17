/**
 * End-to-end test of @scx/primitives (View, Text, Pressable) and the Solid hello built from them (Phase 2 M4, plans/phase-2-design.md
 * section 5 M4, D-61). The twin comparison and the tap run on examples/hello (scx-hello and scx-hello-solid) in hello-solid.test.ts,
 * which this header also governs; the cards twin keeps its own file (cards-solid.test.ts).
 *
 * Ways this can fail, written before the code (D-18), and the check that catches each:
 *
 *  1. The C++ and TS token values drift -> tokens.test.ts; here the Solid hello's fills equal the C++ hello's in the dump.
 *  2. A component wrapper adds or reorders nodes, so the Solid tree no longer equals the C++ twin -> hello-solid.test.ts: trees equal with
 *     ids stripped and pictures byte-equal on one machine, at 1x and 2x, both scenes (and WARP on Windows).
 *  3. The tap goes through scxApp.toggle() and not the event path -> the source of examples/hello/app.tsx has no scxApp, the bundle sets
 *     no scxApp global, and the Phase 1 script (tools/e2e/fixtures/hello-script/tap.json, unchanged) flips the label, the fill and the
 *     knob (+16) through onPress; the trace has the input, event and view lines in order.
 *  4. A reactive prop through a component rewrites a whole style -> the trace of the tap holds prop and text ops only (no create,
 *     destroy, insert or remove), and the count of changed props is at most what the C++ reconciler writes for the same change
 *     (fill, left, one text).
 *  5. Pressable with disabled still fires -> a fixture with a disabled pad: the tap flips nothing, the trace says the press reached the
 *     node and ran no handler; a pad that becomes enabled fires; a disabled pad inside an enabled one swallows the press (it does not
 *     bubble); toggling disabled writes no op (the LISTEN mask does not change).
 *  6. A second copy of Solid is bundled across the packages -> a fixture reads one createSignal identity from @scx/solid and from
 *     @scx/primitives and @scx/tokens in one bundle; the app bundle size is reported and a bundle that imports both has one copy of
 *     solid-js's signal code (one string of its source, counted).
 *  7. The generated Style type changes what compiles -> bun run typecheck covers every example and fixture; shorthands.test.ts adds the
 *     schema-copy case.
 *  8. Startup grows because the runtime script grew -> bun run bench:startup against 9a9713c, 20 warm launches, two interleaved rounds,
 *     both hello twins (artifacts/bench/phase-2/m4/); the limit is 150 ms as D-55 says.
 *  9. A wrapper refuses a legal prop or lets an illegal one through (P13: no accessibility, no motion) -> fixtures with
 *     // @ts-expect-error for role, label, checked, motion, focusable, on View, Text and Pressable; a prop of the element (key, style, ref)
 *     passes through each.
 * 10. A wrapper changes the element it makes -> View is a view, Text a text, Pressable a view with LISTEN; the key reaches the node; a
 *     Text with a number or a signal child writes one text node and changes it in place (one set_text).
 * 11. A handler that throws or removes its own Pressable -> the events.test.ts cases hold for the wrapper too (one report, no crash).
 * 12. The app bundle holds a copy of the renderer, or of Solid, next to the one in the runtime script -> the app bundle (primitives and tokens
 *     included) has no createRenderer and no solid-js source and imports @scx/solid from the global the runtime sets (the Phase 1 split
 *     stays). The primitives are three small functions and ship in each app bundle, not in the runtime script.
 *
 * Artifacts: artifacts/e2e/primitives/ (traces, dumps, the bundle size report); artifacts/e2e/hello-solid/ (trees and PNGs: off, on, after
 * the tap, with the twin comparison).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { bundleApp } from "../../packages/solid/bundle.ts";

import { PRIMARY, ensureDirectory, runExecutable } from "./examples.ts";
import { DEFAULT_BACKEND } from "./js.ts";
import { readTrace, writeFile } from "./script-helpers.ts";

import type { TraceLine } from "./script-helpers.ts";

const TIMEOUT_MS = 120_000;
const DIRECTORY = join("artifacts", "e2e", "primitives");
const FIXTURES = join("tools", "e2e", "fixtures", "primitives");
const HOST = "scx-hello-solid";

ensureDirectory(DIRECTORY);

const tap = (key: string) => ({ step: "pointer", action: "tap", key });
const text = (key: string, expected: string) => ({ step: "assert", key, text: expected });

async function runFixture(fixture: string, name: string, steps: readonly object[]) {
  const bundle = join(DIRECTORY, `${name}.js`);
  const script = writeFile(join(DIRECTORY, `${name}.script.json`), JSON.stringify(steps, null, 2));
  const trace = join(DIRECTORY, `${name}.trace.jsonl`);
  const tree = join(DIRECTORY, `${name}.tree.json`);

  await bundleApp(join(FIXTURES, fixture), bundle);
  const run = await runExecutable(HOST, ["--bundle", bundle, "--script", script, "--trace", trace, "--tree", tree], PRIMARY.environment);

  return { run, trace: readTrace(trace), tree };
}

function opNames(trace: readonly TraceLine[]): string[] {
  return trace.flatMap((line) => (line.type === "batch" ? Object.keys(line.ops ?? {}) : []));
}

describe("Pressable", () => {
  test("a disabled one runs nothing and does not pass the press up; an enabled one counts; unlock enables a gated one", async () => {
    const { run, trace } = await runFixture("pads.tsx", "pads", [
      tap("plain"), text("plain-count", "1"),
      tap("off"), text("off-count", "0"),
      tap("inner"), text("outer-count", "0"),
      tap("gated"), text("gated-count", "0"),
      tap("unlock"),
      tap("gated"), text("gated-count", "1"),
      tap("outer"), text("outer-count", "1"),
    ]);

    expect(run.stderr).not.toContain("script step");
    expect(run.stderr).not.toContain('"type":"error"');
    expect(run.code).toBe(0);
    // The presses on the disabled pads did reach their nodes: the event lines name them.
    expect(trace.flatMap((line) => (line.type === "event" ? [line.key] : []))).toEqual(["plain", "off", "inner", "gated", "unlock", "gated", "outer"]);
  }, TIMEOUT_MS);

  test("a press changes one text node in place: one set_text, one commit, nothing created or removed", async () => {
    const { trace } = await runFixture("pads.tsx", "text-in-place", [tap("plain"), tap("plain")]);
    const batches = trace.filter((line) => line.type === "batch");

    expect(batches.map((line) => line.ops)).toEqual([{ set_text: 1, commit: 1 }, { set_text: 1, commit: 1 }]);
  }, TIMEOUT_MS);

  test("toggling disabled writes no op: the lock flips and nothing reaches the engine", async () => {
    const { run, trace } = await runFixture("pads.tsx", "lock", [tap("unlock")]);

    expect(run.code).toBe(0);
    expect(opNames(trace)).toEqual([]);
  }, TIMEOUT_MS);

  test("a handler that throws is reported once, and the next press still works", async () => {
    const { run, trace } = await runFixture("throws.tsx", "throws", [tap("bad"), tap("good"), text("count", "1")]);
    const errors = run.stderr.split(/\r?\n/u).filter((line) => line.startsWith('{"type":"error"'));

    expect(errors.length).toBe(1);
    expect(errors[0]).toContain('"stage":"dispatch"');
    expect(errors[0]).toContain("press failed on purpose");
    expect(run.code).toBe(1);
    expect(trace.filter((line) => line.type === "event").length).toBe(2);
  }, TIMEOUT_MS);
});

describe("the primitives make the nodes they name", () => {
  test("View is a view, Text a text, Pressable a view; keys reach the nodes; a number child is one text node", async () => {
    const { run, tree } = await runFixture("pads.tsx", "nodes", [text("plain-count", "0")]);
    const dump = readFileSync(tree, "utf8");

    expect(run.code).toBe(0);
    expect(dump).toContain('"type": "text", "key": "plain-count"');
    expect(dump).toContain('"type": "view", "key": "plain"');
    expect(dump).toContain('"type": "view", "key": "page"');
  }, TIMEOUT_MS);
});

describe("types and bundles", () => {
  test("typecheck covers every example and fixture, and each @ts-expect-error in the primitives fixture is an error", async () => {
    const child = Bun.spawn(["bun", "run", "typecheck"], { stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);

    writeFile(join(DIRECTORY, "typecheck.txt"), out + err);
    expect(code).toBe(0);

    const fixture = readFileSync(join(FIXTURES, "types.tsx"), "utf8");

    for (const prop of ["role", "label", "checked", "motion", "focusable"]) expect(fixture).toContain(`<${prop === "label" ? "Text" : prop === "checked" || prop === "focusable" ? "Pressable" : "View"} ${prop}`);
    expect(fixture.match(/@ts-expect-error/gu)?.length ?? 0).toBeGreaterThanOrEqual(8);
  }, TIMEOUT_MS);

  test("an app bundle has no copy of Solid or of the renderer, and the tokens are in it once", async () => {
    const bundle = join(DIRECTORY, "hello-bundle.js");

    const standalone = join(DIRECTORY, "hello-standalone.js");
    const runtimePath = join("build", DEFAULT_BACKEND.preset, "bundles", "scx-solid-runtime.js");

    await bundleApp(join("examples", "hello", "app.tsx"), bundle, "app");
    await bundleApp(join("examples", "hello", "app.tsx"), standalone);
    const source = readFileSync(bundle, "utf8");
    const runtime = readFileSync(runtimePath, "utf8");

    writeFile(join(DIRECTORY, "bundle-sizes.json"), JSON.stringify({ app: statSync(bundle).size, standalone: statSync(standalone).size, runtime: statSync(runtimePath).size }, null, 2));
    // Even a standalone bundle of the app holds one copy of the renderer, though @scx/solid, @scx/primitives and @scx/tokens all import it.
    expect(readFileSync(standalone, "utf8").split("function createRenderer").length - 1).toBe(1);
    expect(source).not.toContain("createRenderer");
    expect(source).not.toContain("solid-js");
    expect(runtime).toContain("createRenderer");
    expect(source.split("#121314ff").length - 1).toBe(1);
    expect(source.split("#4392f7ff").length - 1).toBe(1);
  }, TIMEOUT_MS);
});
