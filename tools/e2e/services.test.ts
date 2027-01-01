/**
 * End-to-end test of the service bridge (step L1b, plans/launcher-l1-design.md, sections 4 and 7): typed C++ services that JS calls
 * and that answer later, with one worker thread per app (D-74). The cases run the real window loop with a real worker in
 * `scx-services-lab`, whose services `test` and `testframe` exist in debug and sanitizer builds only. Headless runs take their
 * answers from a fixture file and use no thread. Output is kept in artifacts/e2e/services/.
 *
 * Ways it can fail, written before the code (D-18). Rows 1 to 9f are the design's table, with its numbers.
 *
 *  1. A slow call freezes the window. An input during `sleep` still draws the next frame. [service-does-not-block]
 *  2. An answer is seen only at the next key. It arrives while the window sleeps, while it is hidden, during a frame, and when the
 *     worker was done before the window existed. [service-wakes]
 *  3. An answer goes to the wrong promise, or the calls of one service run out of order: 1,000 calls to two services. [service-order]
 *  4. An answer reaches the wrong script after a reload: after a good one, and after a failed one, where the old script's calls
 *     still settle and the dead script's do not. [service-reload]
 *  5. The process does not end because a call hangs. [service-hung-exit]
 *  5b. A setting saved just before "Quit" is lost: a write queued behind a slow call is on the disk, and the exit code is 0.
 *      [service-exit-writes]
 *  6. A method throws, or its answer is too large, is not valid text or has a number JSON cannot hold: a failed promise with a code,
 *     the next call works, and the error count stays 0 when the app catches it. [service-bad-answer]
 *  7. JS floods the queue: too many calls, arguments too large (counted in bytes, not letters), too many waiting answers. The last
 *     call inside each limit still works. [service-flood]
 *  8. Two threads touch the same data. The thread sanitizer runs over these cases on macOS (stage 2). First it has to be seen to
 *     report a race that is there on purpose. [race-reported]
 *  9. An idle app with services enters JS or uses the CPU, also while hidden, after a call that ended while it was hidden.
 *     [service-idle]
 *  9b. A promise settles twice or never: calls, cancels and time limits mixed in one run. The tear model service-settles-once does
 *      the same with random steps, reloads and shutdowns (stage 2). [service-settles]
 *  9c. A hung call gives silence: it fails with a code when its time is up. [service-timeout]
 *      The calls after it wait for a worker that never comes back. They fail at once, and work again once it is free. [service-busy]
 *  9d. An unknown service or an unknown method hangs the app. [service-unknown]
 *      So does a worker thread that cannot start. [service-unavailable]
 *  9e. `await`ing the service object calls a method named "then". [service-then]
 *  9f. Answers enter JS after the engine refused a batch, or a broken app can still call. [service-broken]
 *
 * Found while reading the code:
 *
 * 10. The order of a turn is not input, answers, timers, flush: a handler sees an answer before the press that came first, or a
 *     timer runs before an answer that was waiting. [turn-order]
 * 11. Every turn that runs JS draws a frame although the tree did not change, or a change made in a turn is not drawn in it.
 *     [turn-without-frame]
 * 12. Windows: the loop sleeps on an event that a window procedure queued between two waits, as macOS did
 *     (engine/platform/README.md, row 9). [queued-event-not-slept-on]
 * 13. A cancelled call still runs, or a running one never learns of it, or its promise stays open. A cancel after the answer, or a
 *     second one, does something. [service-cancel]
 * 14. The answer of a call that was cancelled or timed out arrives later and settles something, or is counted as an error.
 *     [service-late-answer]
 * 15. The worker wakes a window that has closed, or is waking it while it closes. [service-wake-after-close]
 * 16. One way of closing the window skips the shutdown (the close button, --frames, --exit-after-ms, an error), so a write is lost or
 *     the process hangs on that way only. [service-every-exit]
 * 17. Arguments that JSON cannot hold (a BigInt, a cycle, a lone surrogate) throw inside the app or stop the worker, or a method
 *     trusts an argument of the wrong type. [service-bad-arguments]
 * 18. Text, numbers and nesting change on the way through the bridge. [service-echo]
 * 19. An app that calls no service pays: a thread, more entries into JS, or another tree. [service-free]
 * 20. A failure nobody catches disappears, or is reported more than once. [service-uncaught]
 * 21. Solid 2 reports the failure of a call whose memo run was replaced or disposed, so each letter typed adds an error (section 10,
 *     point 8 of the design). [service-replaced-call]
 * 22. A method on the frame lane runs inside the call, so it can touch the tree while JS is writing it, or it starts the thread.
 *     [service-frame-lane]
 * 23. A headless run calls a real service, or hangs because it has none. [service-headless-none]
 * 24. A fixture answer arrives in the same turn or at a time that varies, so one script gives two pictures, or `wait` does not run it.
 *     [service-fixture]
 * 25. A fixture file that is missing, is not JSON or has an unknown member is found only when a call is made, or --services is
 *     accepted by a window or a C++ app. [services-flag]
 * 26. A browser page that calls a service throws or hangs. [service-unsupported]
 * 27. The test services are in a release build. [service-test-never-release]
 *
 * Found by the two reviews of the first version (stage 2):
 *
 * 28. A call runs out of time and ends by itself at that moment, and the healthy call that starts next is marked as the one that is
 *     over its time: every later call is refused as `busy` until it ends. Only steps in a fixed order reach it.
 *     [rule:service-busy-only-when-held]
 * 29. An answer that is there when the frame thread looks, after the deadline, is thrown away or counted as late.
 *     [service-answer-in-time]
 * 30. The service thread has said that it is done, and what runs after that (destructors of thread_local objects, the thread-detach
 *     code of DLLs) never ends, so the process waits for it without a limit. [service-slow-thread-end]
 * 31. The host takes an id that was used before, so the answer of a cancelled call settles the call that came after it.
 *     [service-id-reused]
 * 32. The fixture holds more waiting answers than the bridge does, so a script passes headless and fails in a window.
 *     [service-fixture-full]
 * 33. A text that JS could send is over the limit when it is printed again, because a line break became six bytes.
 *     [service-short-escapes]
 * 34. A number that no integer holds reaches a cast in a test service, which is undefined. [service-bad-arguments]
 * 35. A hung call holds the process for longer than the limit, and a test that allows half a minute does not see it.
 *     [service-hung-exit]
 * 36. The test of the turn's order passes although two of its three things were served in different turns. [turn-order]
 * 37. A turn that changes nothing asks for a frame that then draws nothing, and the count of drawn frames does not show it.
 *     [turn-without-frame]
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { CAN_POINT, closeWindow, hideWindow, HostRun, killStrays, post, readTrace, until } from "./dev-harness.ts";
import { ensureDirectory, idleCountProblems, loopStats, runExecutable, withoutIds } from "./examples.ts";
import { BACKENDS, binary } from "./js.ts";
import { consoleLines, errorLines, LabRun, serviceScript } from "./services-run.ts";

import type { LoopStats } from "./examples.ts";
import type { LabOptions } from "./services-run.ts";

const ROOT = join("artifacts", "e2e", "services");
const TIMEOUT_MS = 90_000;
const MIB = 1024 * 1024;

type ServiceStats = { readonly thread: boolean; readonly calls: number; readonly late: number };

/** The `services` member of the stats line that a run with --exit-after-ms prints. */
function serviceStats(stdout: string): ServiceStats | undefined {
  const line = stdout.split(/\r?\n/u).find((entry) => entry.startsWith('{"type":"stats"')) ?? "{}";
  // SAFETY: the line is the host's own (windowed_run.cc); the member is missing for an app without services.
  const { services } = JSON.parse(line) as { readonly services?: ServiceStats };

  return services;
}

type Exit = {
  readonly name: string;
  readonly args: (endedPid: number) => readonly string[];
  readonly button?: boolean;
  /** Resolves when the window is told to close. None: the stats line, which LabRun sees. */
  readonly asked?: (run: LabRun) => Promise<boolean>;
};

/** What the thread sanitizer itself adds: its _exit() sleeps that long to see races at the end (its option atexit_sleep_ms). */
function sanitizerSleepMs(): number {
  return (Bun.env["SCX_PRESET"] ?? "").includes("tsan") ? 1000 : 0;
}

/**
 * From the close to the end of a process whose service hangs: the second that the design gives the service thread, and one more for
 * the window, the GPU device and the JS engine to go (row 5 of the design's table). Every wait for the thread must fit in the first.
 */
const CLOSING_MS = 2000 + sanitizerSleepMs();

const SNAP = join(ROOT, "window.png");

/** The frame lines of the trace, drawn or not. */
function frameLines(run: LabRun): ReturnType<typeof readTrace> {
  return readTrace(join(run.folder, "trace.jsonl")).filter((line) => line.type === "frame");
}

function drawnFrames(count: number): (run: LabRun) => Promise<boolean> {
  return (run) => until(`frame ${count} of ${run.title}`, () => (frameLines(run).filter((line) => line.drawn === true).length >= count ? true : undefined));
}

/** The ways to close a window that work from outside or by a flag. */
const EXITS: readonly Exit[] = [
  { name: "exit-after-ms", args: () => ["--exit-after-ms", "300"] },
  { name: "frames", args: () => ["--frames", "3"], asked: drawnFrames(3) },
  { name: "window-snap", args: () => ["--window-snap", SNAP], asked: () => until("the picture", () => (existsSync(SNAP) ? true : undefined)) },
  // It looks at the parent a moment after the first frame, so this measures that moment too.
  { name: "dev-parent-gone", args: (endedPid) => ["--dev", "--dev-parent", String(endedPid)], asked: drawnFrames(1) },
  { name: "close-button", args: () => [], button: true, asked: (run) => closeWindow(run.title).then(() => true) },
];

describe.each(BACKENDS.map((backend) => [backend.name, backend] as const))("services on %s", (_name, backend) => {
  const start = (name: string, options?: LabOptions): Promise<LabRun> => LabRun.start(ROOT, backend, name, options);

  describe("one window, one script", () => {
    let calls: Promise<LabRun> | undefined;

    const runCalls = async (): Promise<LabRun> => {
      const run = await start("calls");

      try {
        await run.until("done", 60_000);
      } finally {
        await run.stop();
      }

      return run;
    };

    /** Runs fixtures/services/calls.tsx once, and gives what one case of it reported, as JSON. */
    const reported = async (name: string): Promise<object | boolean> => {
      calls ??= runCalls();
      const run = await calls;

      expect(errorLines(run.err)).toEqual([]);

      return JSON.parse(run.reported(name) ?? "null");
    };

    test("[service-order] a thousand calls to two services: every answer is its own call's, in the order of each service", async () => {
      expect(await reported("order")).toEqual({ settled: 1000, wrong: 0, test: true, other: true });
    }, TIMEOUT_MS);

    test("[service-bad-answer] a throw and an answer that JSON or the limit cannot hold fail with a code, and the next call works", async () => {
      expect(await reported("badAnswer")).toEqual({
        throws: "internal",
        largest: MIB - 2,
        tooLarge: "answer_too_large",
        text: "bad_answer",
        number: "bad_answer",
        nesting: "bad_answer",
        message: "internal",
        own: "own-code",
        next: "ok",
      });
    }, TIMEOUT_MS);

    test("[service-flood] the last call, byte and answer inside each limit work, and the one after fails with a code", async () => {
      expect(await reported("flood")).toEqual({
        taken: true,
        last: "too_many_calls",
        letters: { fits: "ok", over: "arguments_too_large" },
        wide: { fits: "ok", over: "arguments_too_large" },
        answers: [...Array.from({ length: 16 }, () => "ok"), "answers_full"],
        next: "ok",
      });
    }, TIMEOUT_MS);

    test("[service-unknown] a service and a method that do not exist are refused, each with its code", async () => {
      expect(await reported("unknown")).toEqual(["unknown_service", "unknown_method"]);
    }, TIMEOUT_MS);

    test("[service-then] awaiting the service object gives the object, and no method can be named then", async () => {
      expect(await reported("thenable")).toEqual({ same: true, refused: "TypeError" });
    }, TIMEOUT_MS);

    test("[service-bad-arguments] what JSON cannot hold, and a value of the wrong type, fail the one call", async () => {
      expect(await reported("badArguments")).toEqual({ big: "bad_arguments", cycle: "bad_arguments", surrogate: "bad_arguments", wrongType: "bad_arguments", hugeTime: "bad_arguments", hugeCount: "bad_arguments", next: "ok" });
    }, TIMEOUT_MS);

    test("[service-echo] text, numbers and nesting come back as they went", async () => {
      expect(await reported("echo")).toEqual([]);
    }, TIMEOUT_MS);

    test("[service-short-escapes] a text of line breaks and tabs is as long as JSON.stringify makes it", async () => {
      expect(await reported("escapes")).toBe(true);
    }, TIMEOUT_MS);

    test("[service-cancel] a running call is told, a waiting one never runs, and a cancel after the answer does nothing", async () => {
      // `after` waits behind a sleep of 50 seconds and has 10, so it is answered only if the sleep heard the cancel.
      expect(await reported("cancel")).toEqual({ running: "cancelled", queued: "cancelled", after: "ok", kept: "kept", again: "ok" });
      expect(existsSync(join((await calls)?.folder ?? "", "cancelled.txt"))).toBe(false);
    }, TIMEOUT_MS);

    test("[service-frame-lane] a method on the frame lane runs after the call has returned, and may throw", async () => {
      expect(await reported("frameLane")).toEqual({ answer: "lane: in the method", throws: "internal" });
      const lines = consoleLines((await calls)?.err ?? "").filter((line) => line.startsWith("lane:"));

      expect(lines).toEqual(["lane: before the call", "lane: after the call", "lane: in the method"]);
    }, TIMEOUT_MS);

    test("[service-settles] six hundred calls of every kind with cancels among them: each settles once", async () => {
      expect(await reported("settles")).toEqual({ made: 600, settled: 600, others: [], everyKind: true });
    }, TIMEOUT_MS);

    test("[service-timeout] a call that does not end in its time fails with a code", async () => {
      expect(await reported("timeout")).toMatchObject({ first: "timeout" });
    }, TIMEOUT_MS);

    test("[service-busy] while a call over its time holds the thread new calls fail at once, and work again once it is free", async () => {
      expect(await reported("timeout")).toMatchObject({ busy: "busy", waited: "queued", after: "ok" });
    }, TIMEOUT_MS);
  });

  test("[service-does-not-block] while a call runs, timers and a press change the page and are drawn", async () => {
    const run = await start("block");
    const drawn = (): number => frameLines(run).filter((line) => line.drawn === true).length;

    try {
      expect(await run.until("ticks")).toBe("10");
      // The first change may share the first frame.
      await until("the frames of ten timers", () => (drawn() >= 10 ? true : undefined));

      if (CAN_POINT) {
        const before = drawn();

        await post(run.title, "down", 50, 50);
        await post(run.title, "up", 50, 50);
        await run.until("pressed");
        await until("the frame of the press", () => (drawn() > before ? true : undefined));
      }

      expect(run.reported("answered")).toBeUndefined();
      run.release("go");
      expect(await run.until("answered")).toBe("true");
      expect(errorLines(run.err)).toEqual([]);
    } finally {
      await run.stop();
    }
  }, TIMEOUT_MS);

  test("[service-wakes] an answer is seen when it comes: before the window, between frames, while the window sleeps and while it is hidden", async () => {
    const run = await start("wakes");

    try {
      expect(await run.until("early")).toBe('"early"');
      await run.until("drawing");
      run.release("asleep");
      expect(await run.until("asleep")).toBe("true");

      if (CAN_POINT) await hideWindow(run.title);
      run.release("hidden");
      expect(await run.until("hidden")).toBe("true");
    } finally {
      await run.stop();
    }
  }, TIMEOUT_MS);

  test("[turn-order] in one turn input comes first, then answers, then timers", async () => {
    const run = await start("turn");

    try {
      expect(JSON.parse(await run.until("turn"))).toEqual(["answer", "timer"]);
      await run.until("blocked");

      if (CAN_POINT) {
        await post(run.title, "down", 50, 50);
        await post(run.title, "up", 50, 50);
      }

      run.release("pressed");
      expect(JSON.parse(await run.until("input"))).toEqual(CAN_POINT ? ["press", "answer", "timer"] : ["answer", "timer"]);
    } finally {
      await run.stop();
    }
  }, TIMEOUT_MS);

  test("[turn-without-frame] twenty answers that change nothing draw nothing, and the one that changes the page draws one frame", async () => {
    const run = await start("quiet", { label: "turn-without-frame", args: ["--exit-after-ms", "2500"] });

    expect(await run.ended()).toBe(0);
    expect(run.reported("done")).toBe("true");
    expect(loopStats(run.out).appFrames).toBe(1);
    // A frame that found nothing to draw was asked for by a turn that changed nothing.
    expect(frameLines(run).filter((line) => line.drawn !== true)).toEqual([]);
  }, TIMEOUT_MS);

  describe("a window with services that rests", () => {
    const rest = async (label: string, ms: number): Promise<LoopStats> => {
      const run = await start("quiet", { label, args: ["--exit-after-ms", String(ms)] });

      expect(await run.ended()).toBe(0);
      expect(run.reported("done")).toBe("true");

      return loopStats(run.out);
    };

    const restHidden = async (label: string, ms: number): Promise<LoopStats> => {
      const run = await start("hidden", { label, args: ["--exit-after-ms", String(ms)] });

      await run.until("waiting");
      // It is shown after its first frame, and a window hidden before that would be shown again.
      await until("the first frame", () => (readTrace(join(run.folder, "trace.jsonl")).some((line) => line.type === "frame" && line.drawn === true) ? true : undefined));
      await hideWindow(run.title);
      run.release("hidden");
      await run.until("answered");
      expect(await run.ended()).toBe(0);

      return loopStats(run.out);
    };

    test("[service-idle] after its last answer it enters JS, wakes and draws no more, however long it runs", async () => {
      expect(idleCountProblems(await rest("idle-short", 2000), await rest("idle-long", 5000))).toEqual([]);
    }, TIMEOUT_MS);

    test.skipIf(!CAN_POINT)("[service-idle] so does one that is hidden when its call ends", async () => {
      expect(idleCountProblems(await restHidden("hidden-short", 2500), await restHidden("hidden-long", 5500))).toEqual([]);
    }, TIMEOUT_MS);
  });

  test("[service-late-answer] the answer of a cancelled call is dropped and counted, and is no error", async () => {
    const run = await start("late", { args: ["--exit-after-ms", "2500"] });

    expect(await run.ended()).toBe(0);
    expect(run.reported("code")).toBe('"cancelled"');
    expect(run.reported("next")).toBe('"ok"');
    expect(errorLines(run.err)).toEqual([]);
    expect(serviceStats(run.out)?.late).toBe(1);
  }, TIMEOUT_MS);

  test("[service-answer-in-time] an answer that is there when the frame thread looks counts, and is not late", async () => {
    const run = await start("in-time", { args: ["--exit-after-ms", "3000"] });

    expect(await run.ended()).toBe(0);
    expect(run.reported("code")).toBe('"ok"');
    expect(serviceStats(run.out)?.late).toBe(0);
  }, TIMEOUT_MS);

  test("[service-hung-exit] a call that never returns does not keep the process, and its output is whole", async () => {
    const run = await start("hang", { args: ["--exit-after-ms", "500"] });

    expect(await run.ended()).toBe(0);
    expect(run.closingMs()).toBeLessThan(CLOSING_MS);
    expect(run.reported("hanging")).toBe("true");
    expect(loopStats(run.out).frames).toBeGreaterThan(0);
  }, TIMEOUT_MS);

  test("[service-slow-thread-end] what a call left on the thread does not keep the process either", async () => {
    const run = await start("slow-end", { args: ["--exit-after-ms", "1500"] });

    expect(await run.ended()).toBe(0);
    expect(run.reported("left")).toBe("true");
    expect(run.closingMs()).toBeLessThan(CLOSING_MS);
  }, TIMEOUT_MS);

  test("[service-exit-writes] a write that waits behind a slow call when the window closes is on the disk", async () => {
    const run = await start("exit", { args: ["--exit-after-ms", "1"] });

    expect(await run.ended()).toBe(0);
    expect(readFileSync(join(run.folder, "saved.txt"), "utf8")).toBe("saved");
  }, TIMEOUT_MS);

  for (const exit of EXITS) {
    test.skipIf(exit.button === true && !CAN_POINT)(`[service-every-exit] ${exit.name}: the write is kept, the code is 0, and a hung call does not hold it`, async () => {
      ensureDirectory(ROOT);
      const gone = Bun.spawn([process.execPath, "--version"], { stdout: "ignore" });

      await gone.exited;

      for (const name of ["exit", "hang"]) {
        rmSync(SNAP, { force: true });
        const run = await start(name, { label: `${name}-${exit.name}`, args: exit.args(gone.pid) });

        if (exit.asked !== undefined) {
          await exit.asked(run);
          run.closeAsked();
        }

        expect(await run.ended(), run.err).toBe(0);
        expect(run.closingMs()).toBeLessThan(CLOSING_MS);

        if (name === "exit") expect(readFileSync(join(run.folder, "saved.txt"), "utf8")).toBe("saved");
      }
    }, TIMEOUT_MS);
  }

  test("[service-wake-after-close] a window closes while answers keep coming", async () => {
    for (let round = 0; round < 5; round += 1) {
      const run = await start("stream", { label: `stream-${round}`, args: ["--frames", "5"] });

      expect(await run.ended(), run.err).toBe(0);
      expect(errorLines(run.err)).toEqual([]);
    }
  }, TIMEOUT_MS);

  test("[service-broken] after the engine refused a batch no answer comes in and no call goes out", async () => {
    const run = await start("broken", { args: ["--exit-after-ms", "3000"] });

    await until("the refused batch", () => (errorLines(run.err).length > 0 ? true : undefined));
    run.release("go");
    expect(await run.ended()).toBe(1);
    expect(errorLines(run.err)).toHaveLength(1);
    expect(run.reported("refused")).toBe("9");
    expect(run.reported("answered")).toBeUndefined();
  }, TIMEOUT_MS);

  test("[service-uncaught] a failure nobody catches is reported once, and a caught one is not", async () => {
    const run = await start("uncaught", { args: ["--exit-after-ms", "2500"] });

    expect(await run.ended()).toBe(1);
    expect(run.reported("done")).toBe("true");
    expect(errorLines(run.err)).toHaveLength(1);
    expect(errorLines(run.err)[0]).toContain("a failure of the service's own");
  }, TIMEOUT_MS);

  test("[service-replaced-call] Solid ignores how the call of a replaced or disposed memo ends", async () => {
    const run = await start("replaced", { args: ["--exit-after-ms", "3000"] });

    expect(await run.ended()).toBe(0);
    expect(run.reported("done")).toBe("true");
    expect(consoleLines(run.err).filter((line) => line.startsWith("found="))).toEqual(['found="5 kept"']);
    expect(run.reported("gone")).toBeUndefined();
    expect(errorLines(run.err)).toEqual([]);
  }, TIMEOUT_MS);

  test("[service-unavailable] a thread that cannot start refuses the call, and the app runs on", async () => {
    const run = await start("one", { env: { SCX_PLANT_BUG: "service-no-thread" }, args: ["--exit-after-ms", "1500"] });

    expect(await run.ended()).toBe(0);
    expect(run.reported("label")).toBe('"unavailable"');
  }, TIMEOUT_MS);

  test("[service-free] an app that calls no service starts no thread, enters JS as often and has the same tree", async () => {
    const bundle = join("build", backend.preset, "bundles", "hello-solid.js");
    const trees: string[] = [];
    const entries: number[] = [];

    ensureDirectory(ROOT);

    for (const program of ["scx-app", "scx-services-lab"]) {
      const tree = join(ROOT, `free-${program}.tree.json`);
      const drawn = await runExecutable(program, ["--bundle", bundle, "--size", "320x200", "--tree", tree], {}, TIMEOUT_MS, backend);
      const shown = await runExecutable(program, ["--bundle", bundle, "--exit-after-ms", "1500"], {}, TIMEOUT_MS, backend);

      expect(drawn.code, drawn.stderr).toBe(0);
      expect(shown.code, shown.stderr).toBe(0);
      trees.push(withoutIds(readFileSync(tree, "utf8")));
      entries.push(loopStats(shown.stdout).jsEntries);
      expect(serviceStats(shown.stdout)).toEqual(program === "scx-app" ? undefined : { thread: false, calls: 0, late: 0 });
    }

    expect(trees[1]).toBe(trees[0]);
    expect(entries[1]).toBe(entries[0]);
  }, TIMEOUT_MS);

  test("[service-reload] an answer never reaches another script: after a good reload, and after a failed one that leaves the old script", async () => {
    const target = { label: `services-${backend.name}`, backend };
    const folder = join("artifacts", "e2e", "dev", target.label, "reload");
    const run = await HostRun.start(target, "reload", await serviceScript("reload-first", folder), { program: "scx-services-lab" });
    const line = (text: string): Promise<boolean> => until(text, () => (consoleLines(run.err).includes(text) ? true : undefined));

    const write = async (name: string): Promise<void> => {
      await run.sink.write(new TextEncoder().encode(await serviceScript(name, folder)));
    };

    try {
      await line("first=true");
      await write("reload-second");
      // The first script's call held the worker, so this also shows that its cancel arrived. Both scripts used the same ids.
      await line('second="for the second"');
      await write("reload-dead");
      await until("the failed reload", () => (run.kept() === 1 ? true : undefined));
      await Bun.write(join(folder, "second"), "");
      await line("second-answered=true");
      expect(consoleLines(run.err).filter((entry) => entry.startsWith("first-answered") || entry.startsWith("dead-answered"))).toEqual([]);
    } finally {
      await run.stop();
      killStrays();
    }
  }, TIMEOUT_MS);
});

test("[service-test-never-release] the services that hang and throw are built only with the planted bugs, which no release preset has", () => {
  const cmake = readFileSync(join("engine", "services", "lab", "CMakeLists.txt"), "utf8");
  const target = cmake.indexOf("add_executable(scx-services-lab");
  const before = cmake.slice(0, target);

  // tools/lint/build-flags.ts refuses SCX_PLANTED_BUGS in a release preset, and CMake refuses to configure one.
  expect(target).toBeGreaterThan(0);
  expect(before).toContain("if(SCX_PLANTED_BUGS)");
  expect(before).not.toContain("endif()");

  for (const preset of ["win-release", "mac-release"]) expect(existsSync(binary("scx-services-lab", { name: "v8", preset }))).toBe(false);
});
