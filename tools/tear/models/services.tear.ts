/**
 * Model test: [services] the service bridge with its two threads, one step at a time (D-63, D-74; step L1b, row 9b). The failure list is
 * the section "Step L1b" of tools/tear/README.md, written before this file's code. What it proves is the list of rules at the top of
 * gen/service-checks.ts: random calls on both lanes, answers, throws, cancels, timeouts, reloads that work and fail, a refused batch and
 * a close, where the service thread moves only when a step says so, also in the middle of what the frame thread does.
 *
 * Coverage: each order of the two threads that matters has a label (`...-inside-...`), and so has each kind of step.
 */

import "../hosts/describe-loaded.ts";
import "../hosts/root.ts";
import { g, generated, test } from "@anomaly/tear/mbt";

import { judge } from "../gen/service-checks.ts";
import { SERVICE_HOSTS, SERVICE_SIDES } from "../hosts/services-host.ts";
import { describeNote } from "../hosts/describe-note.ts";

import type { Operation } from "../hosts/services-host.ts";

type State = { closed: boolean; drained: boolean };

const STEPS = 40;

/** The least share of the runs that reaches each, in percent: half of the lowest of seeds 1 to 6 (tools/tear/README.md). */
const COVER = {
  "service:again": 13,
  "service:answered-inside-cancel": 11,
  "service:answered-inside-closed-session": 8,
  "service:answered-inside-closing": 3,
  "service:answered-inside-finishing": 13,
  "service:answered-inside-queued": 34,
  "service:answered-inside-timeout": 32,
  "service:began-inside-cancel": 13,
  "service:began-inside-closed-session": 7,
  "service:began-inside-finishing": 12,
  "service:began-inside-queued": 41,
  "service:began-inside-timeout": 28,
  "service:broken": 4,
  "service:busy": 15,
  "service:cancel": 39,
  "service:drained": 8,
  "service:failed-reload": 11,
  "service:frame-lane": 19,
  "service:hung-at-close": 3,
  "service:late": 40,
  "service:late-after-close": 3,
  "service:next-runs-at-timeout": 10,
  "service:reload": 23,
  "service:same-call-inside-cancel": 10,
  "service:same-call-inside-closed-session": 4,
  "service:same-call-inside-timeout": 29,
  "service:timeout": 35,
  "service:waiting-at-close": 16,
};

/** How many steps the service thread takes at the places that an operation passes. Five are one whole call and the start of the next. */
const INSIDE = g.array(g.frequency([2, g.constant(0)], [3, g.int(1, 6)]), { maxLen: 3 });

const call = g.object({
  op: g.constant("call" as const),
  service: g.frequency([4, g.constant("alpha")], [2, g.constant("beta")], [1, g.constant("framed")]),
  method: g.frequency([3, g.constant("brief")], [2, g.constant("long")]),
  does: g.element(["ok", "ok", "hears", "fails", "throws"]),
  inside: INSIDE,
});

const cancel = g.object({ op: g.constant("cancel" as const), nth: g.int(0, 7), inside: INSIDE });
const named = (op: "again" | "breakApp") => g.object({ op: g.constant(op) });
const service = g.object({ op: g.constant("service" as const), steps: g.int(1, 6) });
const wait = g.object({ op: g.constant("wait" as const), ms: g.element([200, 1000, 1000, 30_000]) });
const turn = g.object({ op: g.constant("turn" as const), inside: INSIDE });

/** A brief call runs out of time while the service thread goes on with the long one behind it, and then the app asks again. */
const expire = g.object({ op: g.constant("expire" as const), before: g.int(1, 3), steps: g.int(1, 6) });

const close = g.object({ op: g.constant("close" as const), inside: g.tuple(g.frequency([1, g.int(0, 3)], [1, g.constant(1000)]), g.int(0, 3)) });
const drain = g.object({ op: g.constant("drain" as const) });

const reload = g.object({
  op: g.constant("reload" as const),
  boot: g.int(0, 2),
  fails: g.frequency([2, g.constant(false)], [1, g.constant(true)]),
  inside: INSIDE,
});

type Act =
  | { readonly op: "call"; readonly service: string; readonly method: string; readonly does: string; readonly inside: readonly number[] }
  | { readonly op: "cancel"; readonly nth: number; readonly inside: readonly number[] }
  | { readonly op: "again" | "breakApp" }
  | { readonly op: "expire"; readonly before: number; readonly steps: number }
  | Exclude<Operation, { op: "js" }>;

function js(fn: string, inside: readonly number[] = []): Operation {
  return { op: "js", fn: `scxModel.${fn}`, inside };
}

function operationsOf(action: Act): readonly Operation[] {
  switch (action.op) {
    case "call":
      return [js(`call.${action.service}.${action.method}.${action.does}`, action.inside)];
    case "cancel":
      return [js(`cancel.nth${action.nth}`, action.inside)];
    case "again":
    case "breakApp":
      return [js(action.op)];
    case "expire":
      return [js("call.alpha.brief.ok"), js("call.alpha.long.ok"), { op: "service", steps: action.before }, { op: "wait", ms: 1000 }, { op: "turn", inside: [action.steps] }, js("call.alpha.long.ok")];
    default:
      return [action];
  }
}

export default test<Act, State, typeof SERVICE_HOSTS>({
  id: "services",
  description: "calls, answers, cancels, timeouts, reloads and a close on the real service bridge, one step of one thread at a time",
  maxSteps: STEPS,
  hosts: SERVICE_HOSTS,
  cover: COVER,
  state: () => ({ closed: false, drained: false }),
  choices: (w) => {
    if (w.state.drained) return [];

    // The last step: then nothing may be open.
    if (w.step >= STEPS - 1) return [generated("drain", drain)];

    if (w.state.closed) return [generated("service", service, 6), generated("call", call, 1), generated("cancel", cancel, 1), generated("drain", drain, 1)];

    // What ends a run is rare at first, and allowed: a counterexample that needs it could not shrink below the first step that has it.
    return [
      generated("call", call, 120),
      generated("cancel", cancel, 40),
      generated("service", service, 50),
      generated("wait", wait, 40),
      generated("turn", turn, 90),
      generated("expire", expire, 30),
      generated("reload", reload, 20),
      generated("again", named("again"), 10),
      generated("breakApp", named("breakApp"), w.step > STEPS / 2 ? 10 : 1),
      generated("close", close, w.step > STEPS / 4 ? 20 : 1),
      generated("drain", drain, 1),
    ];
  },
  act: (w, action) => {
    if (action.op === "close") w.state.closed = true;

    if (action.op === "drain") w.state.drained = true;

    for (const side of SERVICE_SIDES) for (const operation of operationsOf(action)) w.hosts[side]?.send(operation);
  },
  check: (w) => {
    for (const side of SERVICE_SIDES) {
      const seen = w.snapshots[side];

      if (seen === undefined) continue;

      for (const label of judge(seen)) w.collect(label);
    }
  },
});

describeNote("imported the model");
