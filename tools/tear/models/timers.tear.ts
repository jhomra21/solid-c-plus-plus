/**
 * Model test: [timers] on generated apps (D-63, T3). The failure list is the T3 table of tools/tear/README.md (rows 1 to 4, 5 to 7,
 * 13 to 24), written before this file's code. What this model proves, from the app's own log and the engine's state at step
 * boundaries only (no second timer queue, row 1):
 *
 *  - timer-order: fire lines are strictly increasing in (time, arming position) [order-from-log];
 *  - never-early, cleared-never-fires, nothing-overdue, clock-is-driven, idle-no-js, pending-count, throw-once;
 *  - backends-agree: WebAssembly and every native backend give the same log, clock and pending count [backends-named].
 *
 * Coverage (row 2): timer:tie, timer:zero-delay, timer:interval, timer:clear-live, timer:clear-unknown, timer:set-in-callback,
 * timer:clear-in-callback.
 */

import { g, generated } from "@anomaly/tear/mbt";

import { DELAYS, TIMER_COVER, WAITS, inputModel } from "../gen/input-model.ts";

/** What a callback does besides log: nothing, set a timer, clear a slot, throw. */

const THEN = ["n", "n", "n", "s0", "s4", "s16", "c0", "c1", "c2", "t"] as const;

const set = g.object({
  op: g.constant("set" as const),
  label: g.int(0, 3),
  delay: g.element(DELAYS),
  mode: g.frequency([3, g.constant("t" as const)], [1, g.constant("i" as const)]),
  after: g.element(THEN),
});

const clear = g.object({ op: g.constant("clear" as const), label: g.int(0, 6) });
const wait = g.object({ op: g.constant("wait" as const), ms: WAITS });
const now = g.object({ op: g.constant("now" as const) });

export default inputModel({
  id: "timers",
  description: "setTimeout, setInterval, clears, callbacks that set and clear, and waits, on every host of this machine",
  maxSteps: 28,
  cover: TIMER_COVER,
  choices: () => [
        generated("set", set, 6),
        generated("clear", clear, 2),
        generated("wait", wait, 6),
        generated("now", now, 1),
  ],
});
