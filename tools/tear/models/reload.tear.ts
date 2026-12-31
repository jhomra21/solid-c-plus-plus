/**
 * Model test: [reload] a generated app is replaced by another one, on every native backend of this machine (D-63, T4). The failure list
 * is the T4 table of tools/tear/README.md, written before this file's code. What this model proves:
 *
 *  - reload-leaves-nothing: after a reload that worked, the tree (ids included), the timer, handler and node counts and the app's
 *    events are those of a fresh run of B, no timer or handler of A runs, and the frame renderer keeps no old document; a reload that fails
 *    (a syntax error, a top-level throw, a loop, half a file written directly) leaves A's tree and A working.
 *
 * Coverage: reload:ok, reload:failed, reload:input-then-reload, reload:timer-live, reload:half-written, reload:host-saw-partial.
 */

import "../hosts/describe-loaded.ts";
import { g, generated } from "@anomaly/tear/mbt";

import { BURST, DELAYS, PICK, PLACE, WAITS } from "../gen/input-model.ts";
import { KINDS, reloadModel } from "../gen/reload-model.ts";

const tap = g.object({ op: g.constant("tap" as const), pick: PICK, place: PLACE, burst: BURST });
const down = g.object({ op: g.constant("down" as const), pick: PICK, place: PLACE });
const up = g.object({ op: g.constant("up" as const), pick: PICK, place: PLACE });
const wait = g.object({ op: g.constant("wait" as const), ms: WAITS });

const set = g.object({
  op: g.constant("set" as const),
  label: g.int(0, 3),
  delay: g.element(DELAYS),
  mode: g.frequency([3, g.constant("t" as const)], [1, g.constant("i" as const)]),
  after: g.element(["n", "n", "s4", "s16", "c0", "t"] as const),
});

const reload = g.object({ op: g.constant("reload" as const), kind: KINDS });
const snap = g.object({ op: g.constant("snap" as const) });

export default reloadModel({
  id: "reload",
  description: "reloading one generated app into another on every native backend: nothing of the old app is left, a failed reload keeps it",
  maxSteps: 14,
  choices: (model) =>
    model.done
      ? [generated("tap", tap, 5), ...(model.across ? [generated("up", up, 6)] : []), generated("down", down, 2), generated("wait", wait, 3), generated("set", set, 3)]
      : [generated("tap", tap, 4), generated("down", down, 2), generated("set", set, 6), generated("wait", wait, 3), generated("snap", snap, 3), generated("reload", reload, model.held === null ? 6 : 14), ...(model.held === null ? [] : [generated("up", up, 2)])],
});
