/**
 * Model test: [input] taps, presses and handlers on generated apps (D-63, T3). The failure list is the T3 table of
 * tools/tear/README.md (rows 2, 3, 4, 5 to 13, 18, 20 to 23), written before this file's code. What this model proves:
 *
 *  - press-is-the-hit: a tap runs exactly the handler of the node the boxes say was hit, or none [hit-from-boxes];
 *  - removed-never-runs: no handler of a removed node runs, also after a down, a removal and an up [removed-between];
 *  - throw-once: a throwing handler is reported once and the app keeps running [throw-once];
 *  - log-total, command-ran, backends-agree: the app's log is complete, every command ran, and every backend of the
 *    machine gives the same step log and tree [log-is-total] [command-ran] [backends-named].
 *
 * Coverage (row 2): tap:on-removed, tap:press-ends-elsewhere, tap:overlap, tap:burst, tap:off-node, handler:<each>, tap:flood.
 *
 *  - overflow-counted: a flood past the event buffer runs or counts every tap (T5 part 3, row G4).
 */

import "../hosts/describe-loaded.ts";
import { g, generated } from "@anomaly/tear/mbt";

import { BURST, INPUT_COVER, PICK, PLACE, WAITS, inputModel } from "../gen/input-model.ts";

const tap = g.object({ op: g.constant("tap" as const), pick: PICK, place: PLACE, burst: BURST });

// Over the 1,024 records of the event buffer (engine/tree/include/scx/tree/event_buffer.h).
const flood = g.object({ op: g.constant("flood" as const), pick: PICK, taps: g.int(1030, 1200) });
const tapAt = g.object({ op: g.constant("tapAt" as const), x: g.int(0, 419), y: g.int(0, 399) });
const down = g.object({ op: g.constant("down" as const), pick: PICK, place: PLACE });
const up = g.object({ op: g.constant("up" as const), pick: PICK, place: PLACE });
const remove = g.object({ op: g.constant("remove" as const), pick: PICK });
const wait = g.object({ op: g.constant("wait" as const), ms: WAITS });

export default inputModel({
  id: "input",
  description: "taps, presses and handlers on generated apps, on every host of this machine",
  maxSteps: 24,
  cover: INPUT_COVER,
  choices: (model, _view) =>
    model.held === null
      ? [
          generated("tap", tap, 12),
          generated("tap-at", tapAt, 1),
          generated("flood", flood, 1),
          generated("down", down, 3),
          generated("remove", remove, 2),
          generated("wait", wait, 2),
        ]
      : [
          generated("up", up, 5),
          generated("remove", remove, 4),
          generated("wait", wait, 1),
        ],
});
