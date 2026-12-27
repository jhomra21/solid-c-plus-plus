import "../hosts/root.ts";
import { describeNote } from "../hosts/describe-note.ts";
import { assert, g, generated, host, test } from "@anomaly/tear/mbt";

import { BACKENDS } from "../../e2e/js.ts";
import { checkSide } from "./input-checks.ts";
import { RAW_NODES } from "./input-gen.ts";
import { BOOT, plan } from "./input-plan.ts";
import { normalise } from "./input-spec.ts";
import { checkReload, reloadLabels } from "./reload-checks.ts";
import { ReloadRig } from "../hosts/reload-host.ts";
import { nativeMissing } from "../hosts/native.ts";
import { ROOT } from "../hosts/root.ts";

import type { World } from "@anomaly/tear/mbt";
import type { Act, Model } from "./input-plan.ts";
import type { InputSpec } from "./input-spec.ts";
import type { ReloadKind, Seen } from "../hosts/reload-host.ts";
import type { Step } from "../hosts/session.ts";

/**
 * The model of T4 (tools/tear/README.md): a generated app A runs with input and timers, then the bundle of another generated app B is
 * written over it and `scx-app --dev` reloads (the `reload-check` step). One host per native backend of this machine. After a reload that
 * worked, a fresh child runs B from the same bytes (the twin) and every step goes to both; `reload-leaves-nothing` (reload-checks.ts)
 * compares them. A bundle that fails to load must leave A as it was. The rules of T3 (input-checks.ts) still run on the app that runs.
 */

export type Reload = Model & { b: InputSpec | null; reloads: number; done: boolean; input: boolean; across: boolean };

export type Op = Act | { readonly op: "mountTwo"; readonly a: readonly import("./input-spec.ts").RawNode[]; readonly b: readonly import("./input-spec.ts").RawNode[] } | { readonly op: "reload"; readonly kind: ReloadKind } | { readonly op: "snap" };

export type HostAction = { readonly op: "mount"; readonly a: InputSpec; readonly b: InputSpec } | { readonly op: "steps"; readonly steps: readonly Step[] } | { readonly op: "reload"; readonly kind: ReloadKind; readonly held: boolean } | { readonly op: "snap" };

type Snapshot = { readonly mounted: false } | { readonly mounted: true; readonly seen: Seen };

const SIDES_NATIVE = BACKENDS.filter((backend) => nativeMissing(backend) === undefined);

function rigHost(backend: (typeof SIDES_NATIVE)[number]) {
  return host<{ rig: ReloadRig | undefined }, HostAction, null, Snapshot>({
    open: () => {
      process.chdir(ROOT);

      return { rig: undefined };
    },
    act: async (app, action) => {
      process.chdir(ROOT);

      if (action.op === "mount") app.rig = await ReloadRig.open(backend, action.a, action.b);
      else if (app.rig === undefined) throw new Error("steps before the mount");
      else if (action.op === "steps") await app.rig.run(action.steps);
      else if (action.op === "snap") await app.rig.snap();
      else await app.rig.reload(action.kind, action.held);

      return null;
    },
    observe: async (app): Promise<Snapshot> => (app.rig === undefined ? { mounted: false } : { mounted: true, seen: await app.rig.seen() }),
    close: async (app) => {
      await app.rig?.close();
    },
  });
}

export const RELOAD_HOSTS = Object.fromEntries(SIDES_NATIVE.map((backend) => [`native-${backend.name}`, rigHost(backend)] as const));

export const RELOAD_SIDES: readonly string[] = Object.keys(RELOAD_HOSTS);

export type ReloadWorld = World<Reload, typeof RELOAD_HOSTS>;

function seenOf(w: Pick<ReloadWorld, "snapshots">, side: string): Seen | undefined {
  const snap = w.snapshots[side];

  return snap?.mounted === true ? snap.seen : undefined;
}

export function firstSeen(w: Pick<ReloadWorld, "snapshots">): Seen | undefined {
  return RELOAD_SIDES.map((side) => seenOf(w, side)).find((seen) => seen !== undefined);
}

function send(w: ReloadWorld, action: HostAction): void {
  for (const side of RELOAD_SIDES) w.hosts[side]?.send(action);
}

export const RELOAD_COVER = {
  "reload:ok": 20,
  "reload:failed": 20,
  "reload:input-then-reload": 10,
  "reload:timer-live": 10,
  "reload:half-written": 3,
  "reload:host-saw-partial": 3,
  "reload:syntax-error": 3,
  "reload:top-level-throw": 3,
  "reload:held-across": 2,
  "reload:bundle-gone": 3,
};

export const KINDS = g.frequency<ReloadKind>([10, g.constant("ok")], [2, g.constant("syntax")], [2, g.constant("throw")], [3, g.constant("half")], [1, g.constant("loop")]);

function mountAct(w: ReloadWorld, action: Extract<Op, { op: "mountTwo" }>): void {
  w.state.spec = normalise(action.a);
  w.state.b = normalise(action.b);
  w.state.last = BOOT;
  send(w, { op: "mount", a: w.state.spec, b: w.state.b });
}

function reloadAct(w: ReloadWorld, seen: Seen, kind: ReloadKind): void {
  w.state.last = { ...BOOT, op: "reload", logFrom: seen.view.log.length };
  w.state.reloads += 1;
  // The engine drops a press that is held when the app is replaced: nothing is held in the new app.
  // A half-written bundle after the first reload is one that is gone instead, as between a build's delete and its write. It is taken from the
  // count of reloads and not drawn: another kind to draw would change which runs a seed makes, and with them what the plants reach.
  const written = kind === "half" && w.state.reloads > 1 ? "gone" : kind;

  send(w, { op: "reload", kind: written, held: w.state.held !== null });
  w.state.across = w.state.held !== null && kind === "ok";
  w.state.held = null;

  if (kind === "ok") {
    w.state.done = true;
    w.state.spec = w.state.b;
    w.state.waited += 1000;
  }
}

function inputAct(w: ReloadWorld, seen: Seen, action: Exclude<Act, { op: "mount" }>): void {
  if (action.op === "up") w.state.across = false;

  if (action.op === "tap" || action.op === "tapAt" || action.op === "down" || action.op === "up") w.state.input = true;
  const planned = plan(w.state, seen.view, action);

  w.state.last = planned.last;

  if (planned.held !== undefined) w.state.held = planned.held;
  w.state.waited += planned.wait ?? 0;
  w.emit("script", planned.steps);
  send(w, { op: "steps", steps: planned.steps });
}

function act(w: ReloadWorld, action: Op): void {
  if (action.op === "mountTwo") return mountAct(w, action);
  const seen = firstSeen(w);

  if (seen === undefined || action.op === "mount") throw new Error(`${action.op} before the app was running`);

  if (action.op === "snap") {
    w.state.last = { ...BOOT, logFrom: seen.view.log.length };
    send(w, { op: "snap" });

    return;
  }

  if (action.op === "reload") return reloadAct(w, seen, action.kind);
  inputAct(w, seen, action);
}

export type ReloadModel = ReturnType<typeof reloadModel>;

export function reloadModel(options: { readonly id: string; readonly description: string; readonly maxSteps: number; readonly choices: (model: Reload) => import("@anomaly/tear/mbt").Choice<Op>[] }) {
  return test<Op, Reload, typeof RELOAD_HOSTS>({
    id: options.id,
    description: options.description,
    maxSteps: options.maxSteps,
    hosts: RELOAD_HOSTS,
    cover: RELOAD_COVER,
    state: (): Reload => ({ spec: null, waited: 0, held: null, last: BOOT, b: null, reloads: 0, done: false, input: false, across: false }),
    choices: (w) => (w.state.spec === null || firstSeen(w) === undefined ? [generated("mount", g.object({ op: g.constant("mountTwo" as const), a: RAW_NODES, b: RAW_NODES }))] : options.choices(w.state)),
    act: (w, action) => act(w, action),
    check: (w) => {
      for (const side of RELOAD_SIDES) {
        const seen = seenOf(w, side);

        if (seen === undefined) continue;
        checkReload(side, seen);
        checkSide(side, seen.view, w.state);

        if (seen.record !== null) for (const label of reloadLabels(seen.record, w.state.input)) w.collect(label);
      }

      assert(RELOAD_SIDES.length > 0, "backends-agree", "no native build to reload on");
    },
  });
}

describeNote("imported the model");
