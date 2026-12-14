/**
 * End-to-end test of the reconciler, the event buffer and the virtual clock, on examples/reconcile-lab (Phase 1 M4). Each scene is one
 * way a reconciler fails; the table with the same numbers is in engine/tree/README.md. A tap on the lab's "go" button moves the state
 * from step 1 to step 2, so the tree a tap leaves must equal a fresh start of `<scene>@2`.
 *
 * Ways this can fail, written before the code (D-18): the 12 rows of that table, the event buffer overflow (row 13), and the clock:
 *  - a `wait` that depends on real time -> ticker: `wait 2500` counts 2 and `--at 3000` counts 3, and both runs finish at once.
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { PRIMARY, find, readDump, runExecutable } from "./examples.ts";
import { fresh, idsByKey, opsAfterMount, parseDump, scripted } from "./script-helpers.ts";

const TIMEOUT_MS = 60_000;
const DIRECTORY = join("artifacts", "e2e", "reconcile");
const LAB = "scx-reconcile-lab";
const GO = { step: "pointer", action: "tap", key: "go" };

mkdirSync(DIRECTORY, { recursive: true });

async function freshTree(scene: string): Promise<string> {
  const path = join(DIRECTORY, `fresh-${scene}.tree.json`);
  const run = await runExecutable(LAB, ["--scene", scene, "--tree", path], PRIMARY.environment);

  expect(run.code).toBe(0);

  return (await Bun.file(path).text()).replaceAll("\r\n", "\n");
}

describe("reconcile-lab", () => {
  test("1 duplicate keys: refused before any op, at mount and after a tap", async () => {
    const mount = await runExecutable(LAB, ["--scene", "dup-keys@2", "--tree", join(DIRECTORY, "dup.tree.json")], PRIMARY.environment);

    expect(mount.code).toBe(1);
    expect(mount.stderr).toContain('duplicate key "a" under one parent');

    const run = await scripted(DIRECTORY, "dup-keys", LAB, "dup-keys", [{ ...GO, expect_error: "duplicate key" }]);

    expect(run.run.code).toBe(0);
    expect(run.tree.replaceAll("\r\n", "\n")).toBe(await freshTree("dup-keys"));
    expect(run.trace.at(-1)).toMatchObject({ type: "batch", status: "invalid" });
  }, TIMEOUT_MS);

  test("2 a key that changes type: new node, old one destroyed", async () => {
    const run = await scripted(DIRECTORY, "retype", LAB, "retype", [GO]);
    const ops = opsAfterMount(run.trace);

    expect(run.run.code).toBe(0);
    expect(ops["create"]).toBe(1);
    expect(ops["destroy"]).toBe(1);
    expect(fresh(run.tree)).toBe(fresh(await freshTree("retype@2")));
    expect(idsByKey(run.tree)["x"]).not.toBe(idsByKey(await freshTree("retype"))["x"]);
  }, TIMEOUT_MS);

  test("3 keyed reorder: same ids, only inserts", async () => {
    const run = await scripted(DIRECTORY, "reorder-keyed", LAB, "reorder-keyed", [GO]);
    const before = idsByKey(await freshTree("reorder-keyed"));
    const after = idsByKey(run.tree);
    const ops = opsAfterMount(run.trace);

    expect(run.run.code).toBe(0);
    expect(ops["create"]).toBeUndefined();
    expect(ops["destroy"]).toBeUndefined();
    expect(ops["insert"]).toBeGreaterThan(0);
    expect(after).toEqual(before);
    expect(fresh(run.tree)).toBe(fresh(await freshTree("reorder-keyed@2")));
    expect(run.tree.indexOf('"key": "c"')).toBeLessThan(run.tree.indexOf('"key": "a"'));
  }, TIMEOUT_MS);

  test("4 unkeyed reorder: same-type children change text, a different type is replaced", async () => {
    const run = await scripted(DIRECTORY, "reorder-unkeyed", LAB, "reorder-unkeyed", [GO]);
    const ops = opsAfterMount(run.trace);

    expect(run.run.code).toBe(0);
    expect(ops["set_text"]).toBe(2);
    expect(ops["create"]).toBe(1);
    expect(ops["destroy"]).toBe(1);
    expect(fresh(run.tree)).toBe(fresh(await freshTree("reorder-unkeyed@2")));
  }, TIMEOUT_MS);

  test("5 a child moved to another parent is destroyed and created", async () => {
    const run = await scripted(DIRECTORY, "moved", LAB, "moved", [GO]);
    const ops = opsAfterMount(run.trace);

    expect(run.run.code).toBe(0);
    expect(ops["destroy"]).toBe(1);
    expect(ops["create"]).toBe(1);
    expect(ops["create_text"]).toBe(1);
    expect(fresh(run.tree)).toBe(fresh(await freshTree("moved@2")));
  }, TIMEOUT_MS);

  test("6 a text change is one set_text and the tree, rects included, equals a fresh one", async () => {
    const run = await scripted(DIRECTORY, "text", LAB, "text", [GO]);
    const ops = opsAfterMount(run.trace);
    expect(run.run.code).toBe(0);
    expect(ops).toEqual({ set_text: 1, commit: 1 });
    expect(run.tree.replaceAll("\r\n", "\n")).toBe(await freshTree("text@2"));
    expect(find(parseDump(run.tree), "label")?.children?.[0]?.text).toBe("two");
  }, TIMEOUT_MS);

  test("7 a removed prop is unset", async () => {
    const run = await scripted(DIRECTORY, "unset", LAB, "unset", [GO]);
    const ops = opsAfterMount(run.trace);

    expect(run.run.code).toBe(0);
    expect(ops["unset"]).toBeGreaterThan(0);
    expect(run.tree.replaceAll("\r\n", "\n")).toBe(await freshTree("unset@2"));
    expect(find(parseDump(run.tree), "box")?.props?.["fill"]).toBeUndefined();
  }, TIMEOUT_MS);

  test("8 a press that began on a node that is gone does not reach its replacement", async () => {
    const run = await scripted(DIRECTORY, "stale", LAB, "stale-handler", [
      { step: "pointer", action: "down", key: "a" },
      GO,
      { step: "pointer", action: "up", x: 60, y: 80 },
      { step: "assert", key: "hits", text: "a=0 b=0" },
      { step: "pointer", action: "tap", key: "b" },
      { step: "assert", key: "hits", text: "a=0 b=1" },
    ]);

    expect(run.run.stderr).toBe("");
    expect(run.run.code).toBe(0);
  }, TIMEOUT_MS);

  test("9 state changed inside view fails the run and leaves the tree", async () => {
    const mount = await runExecutable(LAB, ["--scene", "in-view@2", "--tree", join(DIRECTORY, "in-view.tree.json")], PRIMARY.environment);

    expect(mount.code).toBe(1);
    expect(mount.stderr).toContain("state changed inside view");

    const run = await scripted(DIRECTORY, "in-view", LAB, "in-view", [{ ...GO, expect_error: "state changed inside view" }]);

    expect(run.run.code).toBe(0);
    expect(run.tree.replaceAll("\r\n", "\n")).toBe(await freshTree("in-view"));
  }, TIMEOUT_MS);

  test("10 a handler that changes state twice, and two taps in one frame, give one view call", async () => {
    const one = await scripted(DIRECTORY, "twice-one", LAB, "twice", [GO, { step: "assert", key: "count", text: "count=2" }]);
    const two = await scripted(DIRECTORY, "twice-burst", LAB, "twice", [{ ...GO, burst: 2 }, { step: "assert", key: "count", text: "count=4" }]);

    for (const run of [one, two]) {
      expect(run.run.stderr).toBe("");
      expect(run.run.code).toBe(0);
      expect(run.trace.filter((line) => line.type === "view")).toHaveLength(2);
    }

    expect(two.trace.filter((line) => line.type === "event" && line.handled === true)).toHaveLength(2);
  }, TIMEOUT_MS);

  test("11 more ids than the engine takes: refused, the runtime stays on its last tree and goes on", async () => {
    const run = await scripted(DIRECTORY, "ids", LAB, "ids", [{ ...GO, expect_error: "invalid_id" }, GO]);

    expect(run.run.stderr).toBe("");
    expect(run.run.code).toBe(0);
    expect(run.trace.filter((line) => line.status === "refused")).toHaveLength(1);
    expect(run.tree.replaceAll("\r\n", "\n")).toBe(await freshTree("ids@3"));
  }, TIMEOUT_MS);

  test("12 a refused batch leaves the El tree behind, not ahead", async () => {
    const run = await scripted(DIRECTORY, "refused", LAB, "refused", [{ ...GO, expect_error: "text_parent" }, GO]);

    expect(run.run.stderr).toBe("");
    expect(run.run.code).toBe(0);
    expect(run.trace.filter((line) => line.status === "refused")).toHaveLength(1);
    expect(run.tree.replaceAll("\r\n", "\n")).toBe(await freshTree("refused@3"));
  }, TIMEOUT_MS);

  test("13 the event buffer drops what does not fit, counts it, and the runtime says so", async () => {
    const run = await scripted(DIRECTORY, "burst", LAB, "twice", [{ ...GO, burst: 3000 }]);
    const dropped = run.trace.find((line) => line.type === "events")?.dropped ?? 0;
    const handled = run.trace.filter((line) => line.type === "event" && line.handled === true).length;

    expect(run.run.code).toBe(0);
    expect(dropped).toBeGreaterThan(0);
    expect(handled + dropped).toBe(3000);
    expect(handled).toBe(1024);
    expect(find(parseDump(run.tree), "count")?.children?.[0]?.text).toBe(`count=${handled * 2}`);
  }, TIMEOUT_MS);

  test("the virtual clock: wait and --at run timers without real time", async () => {
    const started = performance.now();
    const waited = await scripted(DIRECTORY, "ticker-wait", LAB, "ticker", [{ step: "wait", ms: 2500 }, { step: "assert", key: "count", text: "count=2" }]);
    const at = await runExecutable(LAB, ["--scene", "ticker", "--at", "3000", "--tree", join(DIRECTORY, "ticker-at.tree.json")], PRIMARY.environment);

    expect(waited.run.code).toBe(0);
    expect(at.code).toBe(0);
    expect(find(readDump(join(DIRECTORY, "ticker-at.tree.json")), "count")?.children?.[0]?.text).toBe("count=3");
    expect(performance.now() - started).toBeLessThan(5000);
  }, TIMEOUT_MS);
});
