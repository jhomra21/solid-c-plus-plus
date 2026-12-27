import "../hosts/root.ts";
import { describeNote } from "../hosts/describe-note.ts";
import { assert, g, generated, test } from "@anomaly/tear/mbt";

import { HOSTS, SIDES } from "../hosts/input-host.ts";
import { agree, checkSide, labelsOf } from "./input-checks.ts";
import { RAW_NODES } from "./input-gen.ts";
import { BOOT, plan } from "./input-plan.ts";
import { DELAYS, normalise } from "./input-spec.ts";

import type { Choice, World } from "@anomaly/tear/mbt";
import type { Act, Model, Planned } from "./input-plan.ts";
import type { HostAction } from "../hosts/input-host.ts";
import type { View } from "../hosts/session.ts";

export { PLACES } from "./input-plan.ts";

export type { Act, Model } from "./input-plan.ts";

/**
 * The model of T3 (tools/tear/README.md): actions from what the app shows now, one action to every host, the rules read from each
 * host's View at the step boundary. input.tear.ts and timers.tear.ts choose different actions and share everything else, so a rule
 * holds for both. Nothing here keeps a timer queue: the rules (input-rules.ts, input-checks.ts) read the app's own log, and the
 * expected presses (input-plan.ts) come from the boxes of the tree the host showed before the action.
 *
 * Ways it can fail, each with an assertion name (input-checks.ts): the log is out of order or has a gap [log-total]; a command did
 * not run [command-ran]; the press is not the one the boxes say [press-is-the-hit]; a removed node's handler ran [removed-never-runs];
 * a throw was reported more than once, or not at all [throw-once]; the timers [timer-order] [never-early] [cleared-never-fires]
 * [nothing-overdue] [clock-is-driven] [idle-no-js] [pending-count]; the tree is not the one the log builds [tree-matches-log]; a host
 * is missing or two hosts differ [backends-agree].
 */

export type Sides = World<Model, typeof HOSTS>;

/** The View of a side, or undefined before the mount. */
export function viewOf(w: Pick<Sides, "snapshots">, side: string): View | undefined {
  const snap = w.snapshots[side];

  return snap?.mounted === true ? snap.view : undefined;
}

/** The first side with a view: the boxes the model reads. All sides show the same tree, which backends-agree asserts. */
export function firstView(w: Pick<Sides, "snapshots">): View | undefined {
  return SIDES.map((side) => viewOf(w, side)).find((view) => view !== undefined);
}

/** The labels a model names: a run that never collects one fails (tools/tear/README.md, T3 row 2). Each is the least share of trials. */
export const INPUT_COVER = {
  "tap:on-node": 20,
  "tap:off-node": 5,
  "tap:edge": 10,
  "tap:burst": 3,
  "tap:flood": 5,
  "tap:overlap": 5,
  "tap:press-ends-elsewhere": 5,
  "tap:on-removed": 2,
  "handler:style": 5,
  "handler:removeSelf": 3,
  "handler:removeSibling": 3,
  "handler:addChild": 3,
  "handler:timer": 3,
  "handler:throw": 3,
  "handler:text": 3,
};

export const TIMER_COVER = {
  "timer:frame-zero-interval": 5,
  "timer:huge-delay-fired": 5,
  "timer:tie": 3,
  "timer:zero-delay": 10,
  "timer:interval": 5,
  "timer:clear-live": 5,
  "timer:clear-unknown": 5,
  "timer:set-in-callback": 3,
  "timer:clear-in-callback": 2,
};

/** The first choice of every model: the app, until it is mounted. */
export const MOUNT = generated("mount", g.object({ op: "mount", nodes: RAW_NODES }));

export const PICK = g.int(0, 63);

export const PLACE = g.element(["centre", "left", "right", "top", "bottom", "outsideRight", "outsideBelow", "outsideLeft", "outsideAbove"] as const);

export const WAITS = g.element([1, 4, 16, 50, 100, 400]);

/** An action generator: the op is a literal so the fields type-check against Act. */
export const BURST = g.frequency([5, g.constant(1)], [2, g.int(2, 3)]);

export { DELAYS };

function broadcast(w: Sides, action: HostAction): void {
  for (const side of SIDES) w.hosts[side]?.send(action);
}

function mountAct(w: Sides, nodes: Extract<Act, { op: "mount" }>["nodes"]): void {
  const spec = normalise(nodes);

  w.state.spec = spec;
  w.state.last = BOOT;
  broadcast(w, { op: "mount", spec });
}

function stepAct(w: Sides, action: Planned): void {
  const view = firstView(w);

  if (view === undefined) throw new Error(`${action.op} before the app was running`);
  const planned = plan(w.state, view, action);

  w.state.last = planned.last;

  if (planned.held !== undefined) w.state.held = planned.held;
  w.state.waited += planned.wait ?? 0;
  w.emit("script", planned.steps);
  broadcast(w, { op: "steps", steps: planned.steps });
}

function checkAll(w: Sides, model: Model): void {
  const sides = SIDES.flatMap((side) => {
    const view = viewOf(w, side);

    return view === undefined ? [] : [[side, view] as const];
  });

  if (model.spec === null) return;
  const names = sides.map(([side]) => side);

  checkSidesRunning(names);

  for (const [side, view] of sides) checkSide(side, view, model);
  agree(sides);
}

function checkSidesRunning(running: readonly string[]): void {
  assertRunning(running.length === SIDES.length, `only ${running.join(", ")} of ${SIDES.join(", ")} are running`);
}

function assertRunning(ok: boolean, message: string): void {
  assert(ok, "backends-agree", message);
}

/** A model: its choices (what it may do now) over the shared act, reply and check. */
export function inputModel(options: { readonly id: string; readonly description: string; readonly maxSteps: number; readonly cover: Readonly<Record<string, number>>; readonly mount?: Choice<Act>; readonly choices: (model: Model, view: View) => Choice<Act>[] }) {
  return test<Act, Model, typeof HOSTS>({
    id: options.id,
    description: options.description,
    maxSteps: options.maxSteps,
    hosts: HOSTS,
    cover: { ...options.cover },
    state: (): Model => ({ spec: null, waited: 0, held: null, last: BOOT }),
    choices: (w) => {
      const view = firstView(w);

      return view === undefined || w.state.spec === null ? [options.mount ?? MOUNT] : options.choices(w.state, view);
    },
    act: (w, action) => {
      if (action.op === "mount") mountAct(w, action.nodes);
      else stepAct(w, action);
    },
    check: (w) => {
      checkAll(w, w.state);

      const view = firstView(w);

      if (view !== undefined) for (const label of labelsOf(view, w.state)) w.collect(label);
    },
  });
}

describeNote("imported the model");
