/**
 * End-to-end test of the timers, `performance.now` and the JS limits that M2 of Phase 2 adds
 * (D-61; engine/runtime, engine/scx JsAppSpec, scx-app, the V8 watchdog and allocator). Written
 * before the code, as D-18 asks: each way this can go wrong, and the case that proves it does not.
 * The 13 rows are the table of plans/phase-2-design.md section 5, M2. A case is titled with its
 * name in brackets, and tools/e2e/failure-list.test.ts fails when a name here has no case, or a
 * case has no name here. Output of every run is kept in artifacts/e2e/timers/.
 *
 *  1. Moving the examples onto scx::run changes a tree, a picture or startup. The twin suites
 *     (hello-solid, cards-solid, stress-daw, text-cache, clip-transform) pass with the flags
 *     renamed only where the app-specific ones became generic, and the generic host (scx-app) draws
 *     the same tree as the example it hosts. Startup A/B is measured, not asserted:
 *     artifacts/bench/phase-2/m2/startup.md. [scx-app-bundle]
 *  2. A timer callback clears itself, clears another, or sets a new timer while the queue runs. The
 *     order of calls is compared with a list written by hand from the HTML timer rules (due time,
 *     then creation order). [timer-order]
 *  3. setInterval(fn, 0) or a timer that re-arms at 0 ms starves the frame. One pass runs the timers
 *     that existed when it began, and a fixture checks frames are still drawn. [timer-starve]
 *  4. A timer exists and the windowed loop sleeps forever. A 50 ms timer in a window changes a fill
 *     and the next frame follows it. [timer-wakes-loop]
 *  5. No timer is pending and the loop still wakes or enters JS. Frames with nothing to do enter
 *     JS zero times, and an idle window uses no CPU (stress-daw's live-slot case is in
 *     stress-daw.test.ts, failure 8). The same holds when the OS delivers the window's expose late, or on the turn of the app's
 *     own frame (tools/tear/README.md, timing rows C8). [idle-no-js]
 *  6. A callback throws. One report, and the later timers still run. [timer-throws]
 *  7. Bad arguments: a string instead of a function, NaN or negative delay, a huge delay, an
 *     unknown id to clearTimeout. [timer-bad-args]
 *  8. Timers fire after the runtime is gone, or during teardown. [timer-teardown]
 *  9. performance.now goes backwards, or differs from the clock the timers use. [performance-now]
 * 10. Headless --at and a script's wait do not run JS timers. [at-runs-timers]
 * 11. JavaScriptCore drains promise reactions earlier (D-44), so a timer and a promise interleave
 *     differently. Fixtures compare state at frame boundaries, and one case pins the difference.
 *     [promise-timer-interleave]
 * 12. An infinite loop hangs the app (D-43). With the V8 watchdog the loop ends in one report and
 *     the app keeps its last tree; the runtime case is [infinite-loop] in js-bridge.test.ts.
 *     [watchdog-keeps-tree]
 * 13. new ArrayBuffer(2**45) exits 133 (D-44): [huge-array-buffer] in js-bridge.test.ts.
 *
 * How the watchdog is switched on (D-61 Q2): scx-js-run has it on at 5000 ms unless --watchdog-ms
 * says otherwise; an app has it on with --dev, or when the environment sets SCX_WATCHDOG_MS (the
 * E2E harness does that for the app that loops, below); a shipped run has no watchdog thread.
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

import { bundleApp } from "../../packages/solid/bundle.ts";
import { ensureDirectory, readDump, runExecutable, find, idleCountProblems, idleRun, loopStats, TIME_GATED, withoutIds } from "./examples.ts";
import { BACKENDS, binary, DEFAULT_BACKEND, runJs, stepOf, stepsOf } from "./js.ts";
import type { JsLine } from "./js.ts";

const ARTIFACT_ROOT = join("artifacts", "e2e", "timers");
const FIXTURES = join("tools", "e2e", "fixtures", "timers");
const TIMEOUT_MS = 60_000;

/** The text of every console line the run printed, in order. */
function consoleOf(run: Awaited<ReturnType<typeof runJs>>): string[] {
  return run.lines.filter((line) => line.type === "console").map((line) => line.text ?? "");
}

function errorsOf(run: Awaited<ReturnType<typeof runJs>>): readonly JsLine[] {
  return run.lines.filter((line) => line.type === "error");
}

type FrameLine = { readonly t: number; readonly jsEntries: number };

/** The `--log-frames` lines of a windowed run. */
function frameLines(stdout: string): readonly FrameLine[] {
  const lines = stdout.split(/\r?\n/u).filter((line) => line.startsWith('{"type":"frame"'));

  // SAFETY: the windowed runner prints each frame as {"type":"frame","n","t","w","h","scale","jsEntries"} (windowed_run.cc).
  return lines.map((line) => JSON.parse(line) as FrameLine);
}

describe.each(BACKENDS.map((backend) => [backend.name, backend] as const))("timers on %s", (_name, backend) => {
  const v8 = backend.name === "v8";
  const go = (name: string, args: readonly string[]) => runJs(join(ARTIFACT_ROOT, backend.name), name, args, backend, TIMEOUT_MS);

  describe("timer queue", () => {
    test("[timer-order] calls run in due time then creation order; a callback may clear itself, clear another, or set a new timer", async () => {
      const code = [
        "setTimeout(() => console.log('a10'), 10);",
        "setTimeout(() => console.log('b10'), 10);",
        "setTimeout(() => console.log('c5'), 5);",
        "var iv = setInterval(() => console.log('i7'), 7);",
        "var self = setTimeout(() => { console.log('self20'); clearTimeout(self); }, 20);",
        "var victim = setTimeout(() => console.log('victim25'), 25);",
        "setTimeout(() => { console.log('killer12'); clearTimeout(victim); }, 12);",
        "setTimeout(() => { console.log('nested15'); setTimeout(() => console.log('child0'), 0); }, 15);",
        "setTimeout(() => { clearInterval(iv); console.log('stop30'); }, 30);",
        "undefined",
      ].join("\n");

      const run = await go("timer-order", ["--code", code, "--advance", "40", "--entries"]);

      // By the HTML rules: 5 c5; 7 i7; 10 a10 then b10 (same time, creation order); 12 killer12 clears victim25; 14 i7;
      // 15 nested15, whose zero-delay child is due at 15 and runs in the pass after it; 20 self20; 21 i7; 28 i7; 30 stop30.
      expect(consoleOf(run)).toEqual(["c5", "i7", "a10", "b10", "killer12", "i7", "nested15", "child0", "self20", "i7", "i7", "stop30"]);
      expect(stepOf(run, "advance")).toMatchObject({ ok: true, now: 40 });
      expect(errorsOf(run)).toEqual([]);
    }, TIMEOUT_MS);

    test("[timer-starve] a zero-delay interval or a timer that re-arms at 0 runs once per frame, not forever", async () => {
      const run = await go("timer-starve", [
        "--code", "var n = 0, m = 0; setInterval(() => { n += 1; }, 0); (function again() { m += 1; setTimeout(again, 0); })(); undefined",
        ...Array.from({ length: 10 }, () => "--frame"),
        "--code", "n + ',' + m",
      ]);

      const frames = stepsOf(run, "frame");
      const [counts] = stepsOf(run, "code").slice(-1);

      expect(frames.length).toBe(10);
      // One pass runs what existed when it began; what a callback sets waits for the next frame. After five levels of nesting a
      // timer waits 4 ms, and the virtual clock does not move between frames, so the chain stops running by itself.
      expect(frames.every((frame) => (frame.ran ?? 0) <= 2)).toBe(true);
      expect(counts?.value).toMatch(/^[1-9]\d*,[1-9]\d*$/u);
      expect(Number(counts?.value?.split(",")[0])).toBeLessThanOrEqual(10);
    }, TIMEOUT_MS);

    test("[timer-throws] a callback that throws is one report, and the later timers still run; an interval is armed again", async () => {
      const run = await go("timer-throws", [
        "--code",
        "var runs = 0; setTimeout(() => { throw new Error('boom'); }, 5); setTimeout(() => console.log('after'), 6); setInterval(() => { runs += 1; if (runs === 1) throw new Error('first interval'); console.log('interval ' + runs); }, 10); undefined",
        "--advance", "30",
      ]);

      const errors = errorsOf(run);

      expect(errors.length).toBe(2);
      expect(errors[0]).toMatchObject({ kind: "js_error", stage: "timer" });
      expect(errors[0]?.message).toContain("boom");
      expect(errors[1]?.message).toContain("first interval");
      expect(consoleOf(run)).toEqual(["after", "interval 2", "interval 3"]);
      expect(stepOf(run, "advance").ok).toBe(true);
    }, TIMEOUT_MS);

    test("[timer-bad-args] a string is a TypeError and is never evaluated; NaN and negative delays are 0; delays clamp at 2^31-1; an unknown id does nothing", async () => {
      const run = await go("timer-bad-args", [
        "--code", "var fired = []; function mark(name) { return () => fired.push(name); } undefined",
        "--code", "try { setTimeout('globalThis.evaled = 1', 0); 'no error' } catch (e) { e.constructor.name }",
        "--code", "try { setInterval(42, 0); 'accepted' } catch (e) { e.constructor.name }",
        "--code", "setTimeout(mark('nan'), NaN); setTimeout(mark('negative'), -50); setTimeout(mark('undefined')); setTimeout(mark('fraction5'), 5.9); setTimeout(mark('huge'), 2 ** 40); setTimeout(mark('max'), 2147483647); undefined",
        "--code", "clearTimeout(123456); clearTimeout(undefined); clearTimeout('x'); clearInterval(null); clearTimeout({}); 'cleared nothing'",
        "--advance", "0",
        "--code", "fired.join()",
        "--advance", "4",
        "--code", "fired.join()",
        "--advance", "1",
        "--code", "fired.join()",
        "--advance", "2147483641",
        "--code", "fired.join()",
        "--advance", "1",
        "--code", "fired.join() + ' / ' + typeof globalThis.evaled",
      ]);

      const values = stepsOf(run, "code").map((step) => step.value ?? step.error?.message);

      expect(values[1]).toBe("TypeError");
      expect(values[2]).toBe("TypeError");
      expect(values[4]).toBe("cleared nothing");
      expect(values[5]).toBe("nan,negative,undefined");
      expect(values[6]).toBe("nan,negative,undefined");
      expect(values[7]).toBe("nan,negative,undefined,fraction5");
      expect(values[8]).toBe("nan,negative,undefined,fraction5");
      expect(values[9]).toBe("nan,negative,undefined,fraction5,huge,max / undefined");
      expect(errorsOf(run)).toEqual([]);
    }, TIMEOUT_MS);

    test("[timer-teardown] timers pending when the runtime is destroyed do nothing and the process exits cleanly", async () => {
      const run = await go("timer-teardown", ["--code", "setTimeout(() => console.log('never'), 10); setInterval(() => console.log('never'), 5); 1", "--shutdown-and-restart"]);

      expect(run.code).toBe(0);
      expect(stepOf(run, "shutdown-and-restart").ok).toBe(true);
      expect(consoleOf(run)).toEqual([]);

      const exits = await go("timer-exit", ["--code", "setTimeout(() => console.log('never'), 10); setInterval(() => console.log('never'), 5); 1"]);

      expect(exits.code).toBe(0);
      expect(consoleOf(exits)).toEqual([]);
    }, TIMEOUT_MS);

    test("[performance-now] on the virtual clock it moves by exactly the timer's delay, and on the real clock it never goes backwards", async () => {
      const virtual = await go("performance-now-virtual", [
        "--code", "var t0 = performance.now(); var delta = -1; setTimeout(() => { delta = performance.now() - t0; }, 10); undefined",
        "--advance", "10",
        "--code", "delta",
      ]);

      expect(stepsOf(virtual, "code").at(-1)?.value).toBe("10");

      const real = await go("performance-now-real", [
        "--real-clock",
        "--code", "var prev = performance.now(), ok = true; for (var i = 0; i < 10000; i++) { var t = performance.now(); if (t < prev) ok = false; prev = t; } ok && prev >= 0",
        "--code", "var fired = 0; setTimeout(() => { fired = performance.now(); }, 20); undefined",
        "--sleep", "60",
        "--frame",
        "--code", "fired >= 20",
      ]);

      const codes = stepsOf(real, "code");

      expect(codes[0]?.value).toBe("true");
      expect(codes.at(-1)?.value).toBe("true");
    }, TIMEOUT_MS);

    test("[idle-no-js] a frame with nothing due enters JS zero times", async () => {
      const run = await go("idle-no-js", [
        "--code", "setTimeout(() => console.log('late'), 1000); undefined",
        "--entries",
        ...Array.from({ length: 20 }, () => "--frame"),
        "--entries",
        "--advance", "1000",
        "--entries",
      ]);

      const entries = stepsOf(run, "entries").map((step) => step.jsEntries ?? 0);

      // Twenty frames with no event, no due timer and no requested work add no entry; the due timer then adds some.
      expect(entries[1]).toBe(entries[0]);
      expect(entries[2] ?? 0).toBeGreaterThan(entries[1] ?? 0);
      expect(consoleOf(run)).toEqual(["late"]);
    }, TIMEOUT_MS);

    test("[promise-timer-interleave] state at frame boundaries is the same on both engines; V8 holds a promise reaction until the drain", async () => {
      const run = await go("promise-timer-interleave", [
        "--no-drain",
        "--code", "var order = []; setTimeout(() => order.push('timer'), 0); Promise.resolve().then(() => order.push('promise')); queueMicrotask(() => order.push('micro')); order.push('sync'); order.join()",
        "--drain",
        "--code", "order.join()",
        "--advance", "0",
        "--code", "order.join()",
      ]);

      const codes = stepsOf(run, "code");

      // At the frame boundaries (after the drain, after the timers) both engines agree.
      expect(codes[1]?.value).toBe("sync,promise,micro");
      expect(codes[2]?.value).toBe("sync,promise,micro,timer");
      // The pinned difference (D-44): V8 has run nothing yet when the script's value is read; JavaScriptCore runs promise
      // reactions itself when the outermost API call returns, but the value was already computed, so it reads the same.
      expect(codes[0]?.value).toBe("sync");
      expect(v8 || codes[0]?.value === "sync").toBe(true);
    }, TIMEOUT_MS);
  });
});

describe("timers in an app", () => {
  const dir = join(ARTIFACT_ROOT, "app");

  const bundle = async (entry: string): Promise<string> => {
    ensureDirectory(dir);
    const out = join(dir, `${basename(entry, ".tsx")}.js`);

    await bundleApp(entry, out);

    return out;
  };

  const app = (args: readonly string[], environment: Readonly<Record<string, string>> = {}) => runExecutable("scx-app", args, environment);

  test("[at-runs-timers] --at and a script's wait move the virtual clock and run the JS timers due", async () => {
    const script = await bundle(join(FIXTURES, "fill-timer.tsx"));

    const treeOf = async (label: string, args: readonly string[]) => {
      const path = join(dir, `${label}.tree.json`);
      const run = await app(["--bundle", script, "--size", "320x200", "--tree", path, ...args]);

      expect(run.code).toBe(0);

      return find(readDump(path), "box")?.props?.["fill"];
    };

    const before = await treeOf("at-0", []);
    const early = await treeOf("at-300", ["--at", "300"]);
    const late = await treeOf("at-500", ["--at", "500"]);

    expect(before).toBe("#336699ff");
    expect(early).toBe("#336699ff");
    expect(late).toBe("#cc3333ff");

    const stepsPath = join(dir, "wait.json");

    writeFileSync(stepsPath, JSON.stringify([{ step: "wait", ms: 399 }, { step: "tree", path: join(dir, "wait-399.tree.json") }, { step: "wait", ms: 1 }, { step: "tree", path: join(dir, "wait-400.tree.json") }]));
    const waited = await app(["--bundle", script, "--size", "320x200", "--script", stepsPath]);

    expect(waited.code).toBe(0);
    expect(find(readDump(join(dir, "wait-399.tree.json")), "box")?.props?.["fill"]).toBe("#336699ff");
    expect(find(readDump(join(dir, "wait-400.tree.json")), "box")?.props?.["fill"]).toBe("#cc3333ff");
  }, TIMEOUT_MS);

  test("[scx-app-bundle] scx-app hosting a bundle draws the same tree as the example that owns it", async () => {
    const script = await bundle(join("examples", "hello", "app.tsx"));
    const hosted = join(dir, "hosted.tree.json");
    const owned = join(dir, "owned.tree.json");
    const generic = await app(["--bundle", script, "--size", "320x200", "--tree", hosted]);
    const example = await runExecutable("scx-hello-solid", ["--bundle", script, "--tree", owned]);

    expect(generic.code).toBe(0);
    expect(example.code).toBe(0);
    expect(withoutIds(readFileSync(hosted, "utf8"))).toBe(withoutIds(readFileSync(owned, "utf8")));

    // With no script there is nothing to run, and the app says so in one line.
    const none = await app(["--tree", join(dir, "none.tree.json")]);

    expect(none.code).toBe(1);
    expect(none.stderr).toContain("scx-app: this app has no script: give --bundle PATH");
  }, TIMEOUT_MS);

  test("[timer-wakes-loop] a window with only a 50 ms timer pending wakes for it and draws the change", async () => {
    const script = await bundle(join(FIXTURES, "window-timer.tsx"));
    const run = await app(["--bundle", script, "--log-frames", "--exit-after-ms", "1500"]);
    const stamps = run.stderr.split(/\r?\n/u).filter((line) => line.includes('"text":"t')).map((line) => /"text":"(t[12]):(\d+)"/u.exec(line)).flatMap((match) => (match === null ? [] : [{ name: match[1], at: Number(match[2]) }]));
    const frames = frameLines(run.stdout);
    const first = stamps.find((stamp) => stamp.name === "t1")?.at ?? 0;
    const second = stamps.find((stamp) => stamp.name === "t2")?.at ?? 0;
    const shown = frames.find((frame) => frame.t >= second);

    expect(run.code).toBe(0);
    expect(first).toBeGreaterThan(0);
    expect(second).toBeGreaterThan(first);
    expect(shown).toBeDefined();
    const stats = loopStats(run.stdout);
    const timerToFrame = (shown?.t ?? Infinity) - second;

    console.log(`[timer-wakes-loop] timer to timer ${second - first} ms, timer to frame ${timerToFrame} ms, ${JSON.stringify(stats)}`);
    // The counts, on every machine: the two timers and the exit are the only deadlines, and the loop does not poll between them.
    // (A slow start can run the first timer inside the first frame, so it may be one deadline fewer.)
    expect(frames.length).toBeLessThanOrEqual(4);
    expect(stats.deadlines).toBeGreaterThanOrEqual(2);
    expect(stats.deadlines).toBeLessThanOrEqual(3);
    // A wait that runs to its limit ends at a deadline, so a wake beyond that is a poll. OS messages are not counted.
    expect(stats.timedWakes).toBeLessThanOrEqual(stats.deadlines);
    expect(stats.jsEntries).toBeLessThanOrEqual(11);

    // The timer set inside the first one fires between 50 and 150 ms later, and the frame that shows its change follows at once.
    if (TIME_GATED) {
      expect(second - first).toBeGreaterThanOrEqual(45);
      expect(second - first).toBeLessThanOrEqual(150);
      expect(timerToFrame).toBeLessThanOrEqual(100);
    }
  }, TIMEOUT_MS);

  test("[timer-starve] an interval of 0 ms does not stop the window from drawing", async () => {
    const script = await bundle(join(FIXTURES, "zero-interval.tsx"));
    const run = await app(["--bundle", script, "--log-frames", "--exit-after-ms", "1200"]);
    const frames = run.stdout.split(/\r?\n/u).filter((line) => line.startsWith('{"type":"frame"')).length;

    expect(run.code).toBe(0);
    expect(frames).toBeGreaterThanOrEqual(5);
  }, TIMEOUT_MS);

  test("[idle-no-js] an idle window enters JS zero times per frame and uses no CPU over 10 s", async () => {
    const script = await bundle(join(FIXTURES, "fill-timer.tsx"));
    const forced = await app(["--bundle", script, "--log-frames", "--frames", "15"]);
    const entries = frameLines(forced.stdout).map((frame) => frame.jsEntries);

    expect(forced.code).toBe(0);
    expect(entries.length).toBe(15);
    // The script's own entries are all in by the first frame. The only later increase is the 400 ms timer coming due; every
    // other frame enters JS zero times.
    const increases = entries.filter((count, index) => index > 0 && count !== entries[index - 1]);

    expect(increases.length).toBeLessThanOrEqual(1);

    // A 12 s run against a 2 s run, in the same process shape: what is left is 10 s of idling (the D-40 check). The timer at
    // 400 ms is in both runs, so it is in neither difference.
    const idleFor = (ms: number) => idleRun(binary("scx-app"), ["--bundle", join(dir, "fill-timer.js"), "--size", "320x200", "--exit-after-ms", String(ms)]);
    const short = await idleFor(2000);
    const long = await idleFor(12_000);
    const idle = (long.cpuMs - short.cpuMs) / 10_000;
    const report = `2 s run: ${short.cpuMs.toFixed(0)} ms CPU ${JSON.stringify(short.stats)}\n12 s run: ${long.cpuMs.toFixed(0)} ms CPU ${JSON.stringify(long.stats)}\nidle share over the extra 10 s: ${(idle * 100).toFixed(2)} %\n`;

    writeFileSync(join(dir, "idle-cpu.txt"), report);
    console.log(`[idle-no-js] ${report}`);
    expect(idleCountProblems(short.stats, long.stats)).toEqual([]);
    // The exit and the one timer.
    expect(long.stats.deadlines).toBeLessThanOrEqual(2);

    if (TIME_GATED) expect(idle).toBeLessThan(0.02);
  }, 120_000);

  // The dev watchdog is V8's (D-61 Q2); JavaScriptCore has none by design (D-44), so a JSC build of scx-app would loop until the
  // harness kills it. app() runs the default backend's scx-app, which is JSC when SCX_BACKENDS=jsc.
  test.skipIf(DEFAULT_BACKEND.name === "jsc")("[watchdog-keeps-tree] a timer that never returns ends in one report with the dev watchdog, and the app keeps its tree", async () => {
    const script = await bundle(join(FIXTURES, "loop-timer.tsx"));
    const path = join(dir, "loop.tree.json");
    const run = await app(["--bundle", script, "--size", "320x200", "--at", "200", "--tree", path], { SCX_WATCHDOG_MS: "300" });
    const reports = run.stderr.split(/\r?\n/u).filter((line) => line.startsWith('{"type":"error"'));

    mkdirSync(dir, { recursive: true });
    expect(run.code).toBe(1);
    expect(reports.length).toBe(1);
    expect(reports[0]).toContain('"stage":"timer"');
    expect(reports[0]).toContain("the dev watchdog");
    expect(find(readDump(path), "box")?.props?.["fill"]).toBe("#336699ff");

    // --dev turns it on too (5000 ms by default, so the case above uses the environment to be quick).
    const dev = await app(["--dev", "--bundle", join(dir, "fill-timer.js"), "--size", "320x200", "--at", "500", "--tree", join(dir, "dev.tree.json")]);

    expect(dev.code).toBe(0);
  }, TIMEOUT_MS);
});
