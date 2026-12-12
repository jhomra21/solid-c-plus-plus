/**
 * End-to-end test of the JS runtime seam (engine/js, engine/js-host, engine/js-v8): one case per way
 * the runtime can fail, each run through the real scx-js-run executable. The failure list is in
 * engine/js/include/scx/js/runtime.h; the bracketed names are the cases below. Each run's output is
 * kept in artifacts/e2e/js-bridge/<case>.jsonl.
 */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { binary, runJs, stepOf, stepsOf, summaryOf } from "./js.ts";

const ARTIFACT_DIR = join("artifacts", "e2e", "js-bridge");
const TIMEOUT_MS = 60_000;

/** Header words 0..4 are magic, version, write cursor, string cursor, frameSeq; ops start at word 5. */
const CREATE_AND_COMMIT = "u[5]=(3<<8)|1; u[6]=2; u[7]=1; u[8]=(2<<8)|17; u[9]=1; u[2]=10;";

const go = (name: string, args: readonly string[]) => runJs(ARTIFACT_DIR, name, args);

describe("scx-js-run: the runtime works at all", () => {
  test("evaluates a script and prints its value", async () => {
    const run = await go("hello", ["--code", "1+1"]);

    expect(run.code).toBe(0);
    expect(stepOf(run, "code")).toMatchObject({ ok: true, value: "2" });
  }, TIMEOUT_MS);
});

describe("js runtime failure list", () => {
  test("[platform-lifecycle] V8 cannot be disposed while a runtime lives, a second runtime is fine, and no runtime can follow a shutdown", async () => {
    const live = await go("platform-lifecycle", ["--shutdown-platform", "--second-runtime"]);
    const refused = stepOf(live, "shutdown-platform");

    expect(refused.ok).toBe(false);
    expect(refused.error?.message).toContain("cannot be shut down while 1 runtime(s) are alive");
    expect(stepOf(live, "second-runtime")).toMatchObject({ ok: true, value: "2", liveWhileOpen: 2, liveAfter: 1 });

    const after = await go("platform-lifecycle-after", ["--shutdown-and-restart"]);
    const step = stepOf(after, "shutdown-and-restart");

    expect(after.code).toBe(0);
    expect(step).toMatchObject({ ok: true, shutdown: true });
    expect(JSON.stringify(step)).toContain("V8 was shut down and cannot be started again");
  }, TIMEOUT_MS);

  test("[throw-top-level] a script that throws gives the message and the stack, and the process lives on", async () => {
    const run = await go("throw-top-level", ["--code", "throw new Error('boom')", "--code", "'still alive'"]);
    const [thrown, next] = stepsOf(run, "code");

    expect(run.code).toBe(0);
    expect(thrown?.ok).toBe(false);
    expect(thrown?.error?.message).toContain("boom");
    expect(thrown?.error?.stack).toContain("Error: boom");
    expect(thrown?.error?.stack).toContain("inline:1:");
    expect(next).toMatchObject({ ok: true, value: "still alive" });
  }, TIMEOUT_MS);

  test("[throw-in-called-function] a called function that throws is an error with a stack naming the function", async () => {
    const run = await go("throw-in-called-function", ["--code", "function broken(){ throw new RangeError('inner') }", "--call", "broken", "--call", "missing"]);
    const [broken, missing] = stepsOf(run, "call");

    expect(run.code).toBe(0);
    expect(broken?.ok).toBe(false);
    expect(broken?.error?.message).toContain("RangeError: inner");
    expect(broken?.error?.stack).toContain("at broken");
    expect(missing?.ok).toBe(false);
    expect(missing?.error?.message).toContain("missing");
  }, TIMEOUT_MS);

  test("[syntax-error] a syntax error names the place", async () => {
    const run = await go("syntax-error", ["--code", "var x = ;"]);
    const step = stepOf(run, "code");

    expect(run.code).toBe(0);
    expect(step.ok).toBe(false);
    expect(step.error?.message).toContain("SyntaxError");
    expect(step.error?.message).toContain("inline:1:9");
  }, TIMEOUT_MS);

  test("[bad-arguments] a host function given the wrong arguments throws a TypeError the script can catch", async () => {
    const source = "function bad(a){ return __scx_host.measure(a) } function caught(){ try { __scx_host.measure('x') } catch (e) { return e instanceof TypeError ? 'TypeError:' + e.message : 'other' } }";
    const run = await go("bad-arguments", ["--code", source, "--call", "bad", "--arg-string", "x", "--call", "caught"]);
    const [uncaught, caught] = stepsOf(run, "call");

    expect(uncaught?.ok).toBe(false);
    expect(uncaught?.error?.message).toContain("TypeError");
    expect(uncaught?.error?.message).toContain("expected one node id");
    expect(caught).toMatchObject({ ok: true });
    expect(caught?.value).toStartWith("TypeError:expected one node id");
  }, TIMEOUT_MS);

  test("[handle-after-dispose] a handle used after its runtime died is an error, not a crash", async () => {
    const run = await go("handle-after-dispose", ["--dispose-probe"]);
    const step = stepOf(run, "dispose-probe");

    expect(run.code).toBe(0);
    expect(step).toMatchObject({ ok: true, aliveBefore: true, aliveAfter: false });
    expect(step.error?.message).toContain("the runtime that made this value is gone");
  }, TIMEOUT_MS);

  test("[buffer-swap] a sanctioned swap detaches the old views; the writer's next buffers() call sees the new ones", async () => {
    const source = "function size(){ return __scx_host.buffers().ops.byteLength } globalThis.held = __scx_host.buffers().ops; function heldLength(){ return held.byteLength }";
    const run = await go("buffer-swap", ["--code", source, "--call", "size", "--call", "heldLength", "--swap-buffers", "--call", "heldLength", "--call", "size"]);
    const calls = stepsOf(run, "call");

    expect(stepOf(run, "swap-buffers").ok).toBe(true);
    expect(calls.map((call) => call.value)).toEqual(["262144", "262144", "0", "524288"]);
  }, TIMEOUT_MS);

  test("[buffer-swap-unsanctioned] a swap that skips the detach is refused at the next bridge call", async () => {
    const source = "function first(){ return __scx_host.buffers().ops.byteLength } function flush(){ return __scx_host.flushChunk() }";
    const run = await go("buffer-swap-unsanctioned", ["--code", source, "--call", "first", "--swap-buffers-raw", "--call", "flush", "--call", "first", "--call", "flush"]);
    const calls = stepsOf(run, "call");

    expect(calls[1]?.ok).toBe(false);
    expect(calls[1]?.error?.message).toContain("replaced behind JS's back");
    // buffers() hands out the new buffers again, and the next call is accepted.
    expect(calls[2]).toMatchObject({ ok: true, value: "524288" });
    expect(calls[3]?.ok).toBe(true);
  }, TIMEOUT_MS);

  test("[flush-reentry] a bridge call made while the engine applies a batch is refused", async () => {
    const source = `const u = new Uint32Array(__scx_host.buffers().ops); ${CREATE_AND_COMMIT} function inListener(){ return __scx_host.flushChunk() }`;
    const run = await go("flush-reentry", ["--code", source, "--on-change", "inListener", "--apply"]);
    const summary = summaryOf(run);

    expect(stepOf(run, "apply")).toMatchObject({ ok: true, status: "applied", frameSeq: 1, nodes: 2 });
    expect(summary.listenerErrors).toBe(1);
    expect(summary.listenerError).toContain("busy");
  }, TIMEOUT_MS);

  test("[microtasks-explicit] a promise callback runs only when the host drains, never by itself", async () => {
    const source = "globalThis.flag = false; Promise.resolve().then(() => { globalThis.flag = true }); function ran(){ return globalThis.flag }";
    const run = await go("microtasks-explicit", ["--no-drain", "--code", source, "--call", "ran", "--drain", "--call", "ran"]);
    const [before, after] = stepsOf(run, "call");

    expect(before?.value).toBe("false");
    expect(after?.value).toBe("true");
  }, TIMEOUT_MS);

  test("[infinite-loop-recorded] a script that never returns keeps the process running (recorded, not handled)", async () => {
    const child = Bun.spawn([binary("scx-js-run"), "--code", "while (true) {}"], { stdout: "pipe", stderr: "pipe" });
    const outcome = await Promise.race([child.exited.then(() => "exited"), Bun.sleep(2000).then(() => "running")]);

    child.kill();
    await child.exited;
    expect(outcome).toBe("running");
  }, TIMEOUT_MS);

  test("[invalid-utf8-from-native] bytes that are not UTF-8 are refused on the way into JS", async () => {
    const run = await go("invalid-utf8-from-native", ["--code", "function echo(s){ return s }", "--call", "echo", "--arg-hex", "fffe41", "--call", "echo", "--arg-hex", "41c3a9"]);
    const [bad, good] = stepsOf(run, "call");

    expect(bad?.ok).toBe(false);
    expect(bad?.error?.message).toContain("not valid UTF-8");
    expect(good).toMatchObject({ ok: true, value: "Aé" });
  }, TIMEOUT_MS);

  test("[out-of-memory-recorded] running out of heap prints one JSON line and exits with status 70", async () => {
    const run = await go("out-of-memory-recorded", ["--max-heap-mb", "16", "--code", "var a=[]; while(true) a.push(new Array(100000).fill(1));"]);
    const fatal = run.stderr.split(/\r?\n/u).find((line) => line.startsWith('{"type":"fatal"'));

    expect(run.code).toBe(70);
    expect(fatal).toContain('"kind":"out_of_memory"');
  }, TIMEOUT_MS);
});
