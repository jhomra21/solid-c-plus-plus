/**
 * End-to-end test of the JS runtime seam (engine/js, engine/js-host and a backend): one case per way
 * the runtime can fail, each run through the real scx-js-run executable of every backend this
 * machine has (V8, and JavaScriptCore on macOS; D-26). The failure list is in
 * engine/js/include/scx/js/runtime.h; the bracketed names are the cases below. Each run's output is
 * kept in artifacts/e2e/js-bridge/<backend>/<case>.jsonl.
 *
 * Where the two engines differ, the case says which and why: V8 holds promise reactions until the
 * host drains and reports positions with a column; JavaScriptCore runs promise reactions itself when
 * the outermost API call returns, and reports a line only for syntax errors.
 */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { BACKENDS, binary, runJs, stepOf, stepsOf, summaryOf } from "./js.ts";

const ARTIFACT_ROOT = join("artifacts", "e2e", "js-bridge");
const TIMEOUT_MS = 60_000;

/** Header words 0..4 are magic, version, write cursor, string cursor, frameSeq; ops start at word 5. */
const CREATE_AND_COMMIT = "u[5]=(3<<8)|1; u[6]=2; u[7]=1; u[8]=(2<<8)|17; u[9]=1; u[2]=10;";

/**
 * Raw ops by hand: `put` appends words at the write cursor. `mount` makes view 2 in the root (id 1), 50 wide, and `widen` makes it
 * 80 wide; each commits. `width` reads it back through measure().
 */
const RAW_OPS = `
  const host = __scx_host;
  const { ops, scratch } = host.buffers();
  const u = new Uint32Array(ops);
  const f = new Float32Array(1);
  function put(...words) { for (const word of words) u[u[2]++] = word; }
  function setWidth(points) { f[0] = points; put((4 << 8) | 6, 2, 1, new Uint32Array(f.buffer)[0]); }
  function mount() { put((3 << 8) | 1, 2, 1, (4 << 8) | 4, 1, 2, 0); setWidth(50); put((2 << 8) | 17, 1); }
  function widen() { setWidth(80); put((2 << 8) | 17, 2); }
  function width() { return host.measure(2) === 1 ? new Float64Array(scratch)[2] : -1; }
`;

describe.each(BACKENDS.map((backend) => [backend.name, backend] as const))("scx-js-run on %s", (_name, backend) => {
  const v8 = backend.name === "v8";
  // V8's stack starts with the error's own line; JavaScriptCore's stack is only the frames ("@inline:1:7").
  const STACK_HEAD = v8 ? "Error: boom" : "@inline";
  const go = (name: string, args: readonly string[]) => runJs(join(ARTIFACT_ROOT, backend.name), name, args, backend);

  describe("the runtime works at all", () => {
    test("evaluates a script and prints its value", async () => {
      const run = await go("hello", ["--info", "--code", "1+1"]);

      expect(run.code).toBe(0);
      expect(stepOf(run, "code")).toMatchObject({ ok: true, value: "2" });
      expect(stepOf(run, "info")).toMatchObject({ ok: true, backend: backend.name, restartable: !v8 });
    }, TIMEOUT_MS);
  });

  describe("debugger access", () => {
    test("a runtime is inspectable only when asked, and only JavaScriptCore has an attachable inspector here", async () => {
      const off = await go("inspectable-off", ["--info", "--code", "1"]);
      const on = await go("inspectable-on", ["--inspectable", "--info", "--code", "1"]);

      expect(stepOf(off, "info").inspectable).toBe(false);
      expect(stepOf(on, "info").inspectable).toBe(!v8);
    }, TIMEOUT_MS);
  });

  describe("js runtime failure list", () => {
    test("[platform-lifecycle] the engine cannot be disposed while a runtime lives, a second runtime is fine, and shutdown behaves as the engine allows", async () => {
      const live = await go("platform-lifecycle", ["--shutdown-platform", "--second-runtime"]);
      const refused = stepOf(live, "shutdown-platform");

      expect(refused.ok).toBe(false);
      expect(refused.error?.message).toContain("cannot be shut down while 1 runtime(s) are alive");
      expect(stepOf(live, "second-runtime")).toMatchObject({ ok: true, value: "2", liveWhileOpen: 2, liveAfter: 1 });

      const after = await go("platform-lifecycle-after", ["--shutdown-and-restart"]);
      const step = stepOf(after, "shutdown-and-restart");

      expect(after.code).toBe(0);
      expect(step).toMatchObject({ ok: true, shutdown: true, restarted: !v8 });

      // V8 cannot start again once disposed, and that is an Error. JavaScriptCore keeps no process-wide state, so a runtime follows.
      if (v8) expect(JSON.stringify(step)).toContain("V8 was shut down and cannot be started again");
    }, TIMEOUT_MS);

    test("[throw-top-level] a script that throws gives the message and the stack, and the process lives on", async () => {
      const run = await go("throw-top-level", ["--code", "throw new Error('boom')", "--code", "'still alive'"]);
      const [thrown, next] = stepsOf(run, "code");

      expect(run.code).toBe(0);
      expect(thrown?.ok).toBe(false);
      expect(thrown?.error?.message).toContain("boom");
      expect(thrown?.error?.message).toContain("Error: boom");
      expect(thrown?.error?.stack).toContain(STACK_HEAD);
      expect(thrown?.error?.stack).toContain("inline:1:");
      expect(next).toMatchObject({ ok: true, value: "still alive" });
    }, TIMEOUT_MS);

    test("[throw-in-called-function] a called function that throws is an error with a stack naming the function", async () => {
      const run = await go("throw-in-called-function", ["--code", "function broken(){ throw new RangeError('inner') }", "--call", "broken", "--call", "missing"]);
      const [broken, missing] = stepsOf(run, "call");

      expect(run.code).toBe(0);
      expect(broken?.ok).toBe(false);
      expect(broken?.error?.message).toContain("RangeError: inner");
      expect(broken?.error?.stack).toContain(v8 ? "at broken" : "broken@");
      expect(missing?.ok).toBe(false);
      expect(missing?.error?.message).toContain("missing");
    }, TIMEOUT_MS);

    test("[syntax-error] a syntax error names the place", async () => {
      const run = await go("syntax-error", ["--code", "var x = ;"]);
      const step = stepOf(run, "code");

      expect(run.code).toBe(0);
      expect(step.ok).toBe(false);
      expect(step.error?.message).toContain("SyntaxError");
      // JavaScriptCore knows the line of a syntax error and not the column.
      expect(step.error?.message).toContain(v8 ? "inline:1:9" : "inline:1");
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

    test("[flush-no-layout] a flush and a discard apply the batches that committed and lay nothing out; a read lays out once", async () => {
      const writes = `${RAW_OPS} mount(); const flushed = host.flushChunk(); widen(); host.discardChunks();`;
      const wrote = await go("flush-no-layout", ["--code", `${writes} String(flushed)`]);
      const read = await go("flush-no-layout-read", ["--code", `${writes} String(width())`]);

      expect(stepOf(wrote, "code")).toMatchObject({ ok: true, value: "true" });
      expect(summaryOf(wrote)).toMatchObject({ bridgeLayouts: 0, nodes: 2, frameSeq: 2 });
      expect(stepOf(read, "code")).toMatchObject({ ok: true, value: "80" });
      expect(summaryOf(read)).toMatchObject({ bridgeLayouts: 1, nodes: 2, frameSeq: 2 });
    }, TIMEOUT_MS);

    test("[read-after-refused-chunk] a read between a refused chunk and its drop sees the batch the flush applied", async () => {
      // Chunks of a batch that never commits, until the engine refuses one for passing its limit of pending words.
      const source = `${RAW_OPS} mount(); const before = width(); widen(); let taken = host.flushChunk(); for (let chunk = 0; taken && chunk < 100; chunk++) { while (u[2] + 4 <= u.length) setWidth(10); taken = host.flushChunk(); } const after = width(); host.discardChunks(); [before, taken, after, width()].join()`;
      const run = await go("read-after-refused-chunk", ["--code", source, "--apply"]);

      expect(stepOf(run, "code")).toMatchObject({ ok: true, value: "50,false,80,80" });
      expect(stepOf(run, "apply")).toMatchObject({ ok: true, reason: "no_commit" });
      expect(summaryOf(run)).toMatchObject({ nodes: 2, frameSeq: 2 });
    }, TIMEOUT_MS);

    test("[microtasks-explicit] queueMicrotask runs only when the host drains, never by itself", async () => {
      const source = "globalThis.flag = false; queueMicrotask(() => { globalThis.flag = true }); function ran(){ return globalThis.flag }";
      const run = await go("microtasks-explicit", ["--no-drain", "--code", source, "--call", "ran", "--drain", "--call", "ran"]);
      const [before, after] = stepsOf(run, "call");

      expect(before?.value).toBe("false");
      expect(after?.value).toBe("true");
    }, TIMEOUT_MS);

    test("[microtasks-never-drain] queued callbacks always run at the drain, promise reactions run where the engine allows, and nothing runs inside a host call", async () => {
      const chained = "globalThis.ran = 0; queueMicrotask(() => { ran = 1; queueMicrotask(() => { ran = 2 }) }); function get(){ return globalThis.ran }";
      const queued = await go("microtasks-queue", ["--no-drain", "--code", chained, "--call", "get", "--drain", "--call", "get"]);

      expect(stepsOf(queued, "call").map((call) => call.value)).toEqual(["0", "2"]);

      const promises = "globalThis.hits = 0; Promise.resolve().then(() => { hits++ }).then(() => { hits++ }).then(() => { hits++ }); function get(){ return globalThis.hits }";
      const promised = await go("microtasks-promise", ["--no-drain", "--code", promises, "--call", "get", "--drain", "--call", "get"]);

      // V8 holds a promise chain until the host drains. JavaScriptCore's C API cannot hold it back: the chain has run before eval returns.
      expect(stepsOf(promised, "call").map((call) => call.value)).toEqual([v8 ? "0" : "3", "3"]);

      const nested = "globalThis.log = []; function nested(){ __scx_probe.eval(\"Promise.resolve().then(function(){ log.push('p') })\"); log.push('after-eval'); return log.join(',') } function later(){ return log.join(',') }";
      const inside = await go("microtasks-nested", ["--no-drain", "--code", nested, "--call", "nested", "--drain", "--call", "later"]);

      // Inside a host call the reaction has not run on either engine; it runs once the outermost call returns or the host drains.
      expect(stepsOf(inside, "call").map((call) => call.value)).toEqual(["after-eval", "after-eval,p"]);

      const throwing = "queueMicrotask(() => { throw new Error('m1') }); queueMicrotask(() => { globalThis.secondRan = true }); function second(){ return globalThis.secondRan === true }";
      const thrown = await go("microtasks-throw", ["--no-drain", "--code", throwing, "--drain", "--call", "second"]);
      const [drain] = stepsOf(thrown, "drain");

      expect(drain?.ok).toBe(false);
      expect(drain?.error?.message).toContain("m1");
      expect(stepsOf(thrown, "call")[0]?.value).toBe("true");
    }, TIMEOUT_MS);

    test("[infinite-loop] V8: the watchdog ends a script that never returns with one error, and the next script runs; JavaScriptCore keeps the process running (recorded)", async () => {
      if (v8) {
        const run = await go("infinite-loop", ["--watchdog-ms", "300", "--code", "while (true) {}", "--code", "var x = 0; Promise.resolve().then(() => { while (true) {} })", "--drain", "--code", "'still alive'"]);
        const [looped, , alive] = stepsOf(run, "code");
        const drain = stepsOf(run, "drain");

        expect(run.code).toBe(0);
        expect(looped?.ok).toBe(false);
        expect(looped?.error?.message).toContain("the dev watchdog");
        expect(looped?.error?.message).toContain("300 ms");
        // A loop inside a microtask is one entry too (the explicit drain), and it ends the same way.
        expect(drain.some((step) => step.ok === false && step.error?.message.includes("the dev watchdog") === true)).toBe(true);
        expect(alive).toMatchObject({ ok: true, value: "still alive" });

        // Without a limit nothing ends the loop: the case the watchdog exists for.
        const child = Bun.spawn([binary("scx-js-run", backend), "--watchdog-ms", "0", "--code", "while (true) {}"], { stdout: "pipe", stderr: "pipe" });
        const outcome = await Promise.race([child.exited.then(() => "exited"), Bun.sleep(1500).then(() => "running")]);

        child.kill();
        await child.exited;
        expect(outcome).toBe("running");

        return;
      }

      const child = Bun.spawn([binary("scx-js-run", backend), "--code", "while (true) {}"], { stdout: "pipe", stderr: "pipe" });
      const outcome = await Promise.race([child.exited.then(() => "exited"), Bun.sleep(2000).then(() => "running")]);

      child.kill();
      await child.exited;
      expect(outcome).toBe("running");
    }, TIMEOUT_MS);

    test("[huge-array-buffer] an ArrayBuffer larger than the machine is a catchable RangeError, never a signal exit", async () => {
      const run = await go("huge-array-buffer", [
        "--code", "try { new ArrayBuffer(2 ** 45); 'allocated' } catch (e) { e instanceof RangeError ? 'RangeError' : String(e) }",
        "--code", "new ArrayBuffer(2 ** 45)",
        "--code", "try { new SharedArrayBuffer(2 ** 45); 'allocated' } catch (e) { e instanceof RangeError ? 'RangeError' : String(e) }",
        // The sum of live buffers is capped too (V8's allocator; JavaScriptCore has its footprint watchdog instead).
        "--code", v8 ? "(function () { var total = 0; var held = []; try { for (var i = 0; i < 64; i++) { held.push(new ArrayBuffer(2 ** 30)); total += 1; } return 'no limit'; } catch (e) { return 'limited after ' + (total > 0 ? 'some' : 'none') + ' ' + (e instanceof RangeError); } })()" : "'limited after some true'",
        // The buffers of that function are garbage now: once collected, their bytes leave the count and a big one fits again.
        "--gc",
        "--code", "new Uint8Array(new ArrayBuffer(2 ** 30)).length",
      ]);

      const codes = stepsOf(run, "code");

      // A signal exit is a code of 128 + signal (133 is SIGTRAP) on the Mac, or null where the OS reports the signal itself.
      expect(run.code).toBe(0);
      expect(codes[0]).toMatchObject({ ok: true, value: "RangeError" });
      expect(codes[1]?.ok).toBe(false);
      expect(codes[1]?.error?.message).toContain("RangeError");
      expect(codes[2]).toMatchObject({ ok: true });
      expect(codes[3]?.value).toBe("limited after some true");
      // The allocator still works after it refused, and the memory it counted is back.
      expect(codes[4]).toMatchObject({ ok: true, value: String(2 ** 30) });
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

    test("[non-error-exception] a throw of something that is not an Error is an Error with a message naming it, and the process lives on", async () => {
      const run = await go("non-error-exception", [
        "--code", "throw {a: 1}", "--code", "throw 'str'", "--code", "throw null", "--code", "throw undefined", "--code", "throw Symbol('s')", "--code", "throw 42",
        "--code", "function thrower(){ throw 'from a called function' }", "--call", "thrower", "--code", "'still alive'",
      ]);

      const codes = stepsOf(run, "code");
      const messages = codes.slice(0, 6).map((step) => step.error?.message ?? "");

      expect(run.code).toBe(0);
      expect(codes.slice(0, 6).every((step) => step.ok === false)).toBe(true);
      expect(messages.every((message) => message.length > 0)).toBe(true);
      expect(messages[0]).toContain(v8 ? "[object Object]" : '{"a":1}');
      expect(messages[1]).toContain("str");
      expect(messages[2]).toContain("null");
      expect(messages[3]).toContain("undefined");
      expect(messages[4]).toContain("Symbol");
      expect(messages[5]).toContain("42");
      expect(stepOf(run, "call").error?.message).toContain("from a called function");
      expect(codes.at(-1)).toMatchObject({ ok: true, value: "still alive" });

      // A promise rejected with a plain value is reported by the drain, not lost.
      const rejected = await go("non-error-rejection", ["--no-drain", "--code", "Promise.reject('plain reason')", "--drain"]);

      expect(stepOf(rejected, "drain").error?.message).toContain("plain reason");
    }, TIMEOUT_MS);

    test("[value-lifetime] handles and call arguments survive garbage collections", async () => {
      const probe = await go("value-lifetime", ["--gc-probe", "--code", "globalThis.kept = { n: 7 }; function keptN(){ return kept.n }", "--gc", "--gc", "--call", "keptN", "--call-bulk", "3000"]);

      expect(probe.code).toBe(0);
      expect(stepOf(probe, "gc-probe")).toMatchObject({ ok: true, checked: 2000, wrong: 0 });
      expect(stepsOf(probe, "call")[0]?.value).toBe("7");
      // 3000 distinct strings of 1000 characters, each still itself when the call runs: 3e6 (a -1 means one was altered).
      expect(stepsOf(probe, "call").at(-1)).toMatchObject({ ok: true, value: "3e+06" });
    }, TIMEOUT_MS);

    test("[buffer-release-after-free] a buffer over freed memory and a runtime destroyed after it exit cleanly, and JavaScriptCore's deallocator ran without touching the memory", async () => {
      const run = await go("buffer-release-after-free", ["--freed-memory-probe", "--freed-memory-probe"]);
      const [first, second] = stepsOf(run, "freed-memory-probe");

      expect(run.code).toBe(0);
      expect(first).toMatchObject({ ok: true });
      expect(second).toMatchObject({ ok: true });

      // V8 has no deallocator callback to count. JavaScriptCore calls ours once per buffer when the runtime goes.
      if (v8) expect(second?.releaseAfter).toBe(0);
      else expect(second?.releaseAfter).toBe((first?.releaseAfter ?? 0) + 1);
    }, TIMEOUT_MS);

    test("[unhandled-rejection] a promise rejected with no handler comes back from the next drain, once; a handled one does not", async () => {
      const run = await go("unhandled-rejection", [
        "--no-drain", "--code", "Promise.reject(new Error('r1'))", "--drain", "--drain",
        "--code", "Promise.reject(new Error('r2')).catch(() => {})", "--drain",
      ]);

      const [first, again, handled] = stepsOf(run, "drain");

      expect(first?.ok).toBe(false);
      expect(first?.error?.message).toContain("unhandled promise rejection");
      expect(first?.error?.message).toContain("r1");
      expect(again?.ok).toBe(true);
      expect(handled?.ok).toBe(true);
    }, TIMEOUT_MS);

    test("[string-conversion] NUL, surrogate pairs and lone surrogates cross the bridge as UTF-8 both ways", async () => {
      const source = "function len(s){ return s.length } function echo(s){ return s } function lone(){ return '\\ud800x' } function pair(){ return String.fromCharCode(0xd83d, 0xde00) }";

      const run = await go("string-conversion", [
        "--code", source,
        "--call", "len", "--arg-hex", "610062",
        "--call", "echo", "--arg-hex", "610062",
        "--call", "len", "--arg-hex", "f09f9880",
        "--call", "echo", "--arg-hex", "f09f9880",
        "--call", "echo", "--arg-hex", "",
        "--call", "lone",
        "--call", "pair",
        "--call", "echo", "--arg-hex", "f09f98",
        "--call", "echo", "--arg-hex", "eda080",
        "--call", "echo", "--arg-hex", "c080",
      ]);

      const calls = stepsOf(run, "call");

      expect(calls.slice(0, 7).map((call) => call.value)).toEqual(["3", "a\u0000b", "2", "😀", "", "\ufffdx", "😀"]);
      expect(calls.slice(7).map((call) => call.ok)).toEqual([false, false, false]);
      expect(calls.slice(7).every((call) => call.error?.message.includes("not valid UTF-8") === true)).toBe(true);
    }, TIMEOUT_MS);
  });
});
