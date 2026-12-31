/**
 * Model test: [timers] on generated apps (D-63, T3). The failure list is the T3 table of tools/tear/README.md (rows 1 to 4, 5 to 7,
 * 13 to 24), written before this file's code. What this model proves, from the app's own log and the engine's state at step
 * boundaries only (no second timer queue, row 1):
 *
 *  - timer-order: fire lines are strictly increasing in (time, arming position) [order-from-log];
 *  - once-per-frame: in one frame no timer runs twice, and none armed in it runs (T5 part 3, row G5);
 *  - never-early, cleared-never-fires, nothing-overdue, clock-is-driven, idle-no-js, pending-count, throw-once;
 *  - backends-agree: WebAssembly and every native backend give the same log, clock and pending count [backends-named].
 *
 * Coverage (row 2): timer:tie, timer:zero-delay, timer:interval, timer:clear-live, timer:clear-unknown, timer:set-in-callback,
 * timer:clear-in-callback.
 */

import "../hosts/describe-loaded.ts";
import { g, generated } from "@anomaly/tear/mbt";

import { DELAYS, TIMER_COVER, WAITS, inputModel } from "../gen/input-model.ts";
import { liveTimers } from "../gen/input-rules.ts";

/** What a callback does besides log: nothing, set a timer, clear a slot, throw. */

const THEN = ["n", "n", "n", "s0", "s4", "s16", "c0", "c1", "c2", "t"] as const;

const set = g.object({
  op: g.constant("set" as const),
  label: g.int(0, 3),
  // Past 2^31 - 1 ms a delay is clamped to it.
  delay: g.frequency([8, g.element(DELAYS)], [1, g.element([2_147_483_647, 2 ** 40])]),
  mode: g.frequency([3, g.constant("t" as const)], [1, g.constant("i" as const)]),
  after: g.element(THEN),
});

const clear = g.object({ op: g.constant("clear" as const), label: g.int(0, 6) });
const wait = g.object({ op: g.constant("wait" as const), ms: WAITS });
const now = g.object({ op: g.constant("now" as const) });
const frame = g.object({ op: g.constant("frame" as const) });

// Long enough for a clamped delay. An interval would run through all of it, so only with none live.
const longWait = g.object({ op: g.constant("wait" as const), ms: g.constant(2_147_483_647) });

export default inputModel({
  id: "timers",
  description: "setTimeout, setInterval, clears, callbacks that set and clear, and waits, on every host of this machine",
  maxSteps: 28,
  cover: TIMER_COVER,
  choices: (_model, view) => [
    generated("set", set, 6),
    generated("clear", clear, 2),
    generated("wait", wait, 6),
    generated("now", now, 1),
    generated("frame", frame, 3),
    ...(liveTimers(view.log).some((timer) => timer.armed.mode === "i") ? [] : [generated("long-wait", longWait, 2)]),
  ],
});
