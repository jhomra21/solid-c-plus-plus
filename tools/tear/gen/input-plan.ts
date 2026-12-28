import { keyedBoxes, modelNode } from "./boxes.ts";

import type { Dumped, Keyed } from "./boxes.ts";
import type { InputSpec, RawNode } from "./input-spec.ts";
import { liveTimers } from "./input-rules.ts";
import type { Step, View } from "../hosts/session.ts";

/**
 * What each action of the models (tools/tear/README.md, T3) does to the hosts and what the boxes say must follow: one `plan` per
 * action, made from the View the first host showed before it. The expected presses come from the boxes of that tree alone (the
 * engine is never asked what it would hit), as `hit-agrees-with-boxes` reads them.
 *
 * Ways it can be wrong: the point is computed from a tree that is not the one the host has (the plan is made at the step boundary,
 * from the View of that boundary), and a press is expected where the router makes none (the up must land on the Pressable the down
 * landed on, and the node must still be there).
 */

export const PLACES = ["centre", "left", "right", "top", "bottom", "outsideRight", "outsideBelow", "outsideLeft", "outsideAbove"] as const;

export type Place = (typeof PLACES)[number];

export type Act =
  | { readonly op: "mount"; readonly nodes: readonly RawNode[] }
  | { readonly op: "tap"; readonly pick: number; readonly place: Place; readonly burst: number }
  | { readonly op: "down"; readonly pick: number; readonly place: Place }
  | { readonly op: "up"; readonly pick: number; readonly place: Place }
  /** More taps in one frame than the event buffer has records. */
  | { readonly op: "flood"; readonly pick: number; readonly taps: number }
  | { readonly op: "tapAt"; readonly x: number; readonly y: number }
  | { readonly op: "remove"; readonly pick: number }
  | { readonly op: "wait"; readonly ms: number }
  | { readonly op: "set"; readonly label: number; readonly delay: number; readonly mode: "t" | "i"; readonly after: string }
  | { readonly op: "clear"; readonly label: number }
  | { readonly op: "now" }
  | { readonly op: "frame" };

export type Planned = Exclude<Act, { readonly op: "mount" }>;

/** What a step must show: set by the action, read by the rules at the boundary. */
export type Last = {
  readonly op: string;
  readonly logFrom: number;
  /** The keys that must have been pressed, in order; null when the action presses nothing the model checks. */
  readonly presses: readonly string[] | null;
  /** The node a flood of taps went to and how many there were: each press runs or is counted as dropped. */
  readonly flood?: { readonly key: string; readonly taps: number };
  readonly cmd: string | null;
  readonly wait: boolean;
  /** The step was one frame, in which no timer runs twice. */
  readonly frame?: true;
  readonly idle: boolean;
  readonly probe: boolean;
  readonly cover: readonly string[];
};

export type Model = {
  spec: InputSpec | null;
  waited: number;
  held: { readonly key: string | null } | null;
  last: Last;
};

export const BOOT: Last = { op: "boot", logFrom: 0, presses: null, cmd: null, wait: false, idle: false, probe: false, cover: [] };

export type Plan = { readonly steps: readonly Step[]; readonly last: Last; readonly held?: Model["held"]; readonly wait?: number };

type Ctx = {
  readonly model: Model;
  readonly spec: InputSpec;
  readonly view: View;
  readonly boxes: readonly Keyed[];
  readonly handled: readonly Keyed[];
  readonly base: Last;
};

const ORIGIN: Keyed = { key: "n0", parent: null, left: 0, top: 0, width: 1, height: 1 };

function rootOf(view: View): Dumped {
  // SAFETY: the tree is the dump of engine/tree/src/dump.cc.
  return JSON.parse(view.tree) as Dumped;
}

type Known = { readonly kind: string; readonly handler: string };

/** What the app says of a key: the spec's nodes, and the Pressables a handler added. */
function knownOf(spec: InputSpec): (key: string) => Known | undefined {
  const byKey = new Map(spec.nodes.map((node) => [node.key, { kind: node.kind, handler: node.handler }]));

  return (key) => byKey.get(key) ?? (key.startsWith("a") ? { kind: "Pressable", handler: "style" } : undefined);
}

export function handlerOf(spec: InputSpec, key: string): string {
  return knownOf(spec)(key)?.handler ?? "none";
}

/** The key of the nearest Pressable up from the node the boxes say is at the point, or null. */
export function presserAt(view: View, spec: InputSpec, x: number, y: number): string | null {
  const root = rootOf(view);
  const parents = new Map(keyedBoxes(root).map((box) => [box.key, box.parent]));
  const known = knownOf(spec);

  for (let key = modelNode(root, x, y)?.key ?? null; key !== null; key = parents.get(key) ?? null) {
    if (known(key)?.kind === "Pressable") return key;
  }

  return null;
}

export function aliveKeys(view: View): readonly Keyed[] {
  return keyedBoxes(rootOf(view));
}

type Point = { readonly x: number; readonly y: number };

function pointOf(box: Keyed, place: Place): Point {
  const cx = box.left + Math.floor(box.width / 2);
  const cy = box.top + Math.floor(box.height / 2);
  const right = box.left + box.width;
  const bottom = box.top + box.height;
  const at = (x: number, y: number): Point => ({ x: Math.max(0, Math.min(419, Math.round(x))), y: Math.max(0, Math.min(399, Math.round(y))) });

  switch (place) {
    case "centre":
      return at(cx, cy);
    case "left":
      return at(box.left, cy);
    case "right":
      return at(right - 1, cy);
    case "top":
      return at(cx, box.top);
    case "bottom":
      return at(cx, bottom - 1);
    case "outsideRight":
      return at(right, cy);
    case "outsideBelow":
      return at(cx, bottom);
    case "outsideLeft":
      return at(box.left - 1, cy);
    case "outsideAbove":
      return at(cx, box.top - 1);
  }
}

/** Two picks in three land on a node that has a handler, so the handlers of the closed set all get pressed. */
function pickPoint(ctx: Ctx, pick: number, place: Place): Point {
  const pool = pick % 3 !== 0 && ctx.handled.length > 0 ? ctx.handled : ctx.boxes;

  return pointOf(pool[Math.floor(pick / 3) % Math.max(1, pool.length)] ?? ORIGIN, place);
}

function isAncestor(parents: ReadonlyMap<string, string | null>, ancestor: string, key: string): boolean {
  for (let at = parents.get(key) ?? null; at !== null; at = parents.get(at) ?? null) {
    if (at === ancestor) return true;
  }

  return false;
}

/** Whether two boxes that are not each other's ancestors both contain the point: a real overlap, not a child in its parent. */
function overlaps(ctx: Ctx, at: Point): boolean {
  const parents = new Map(ctx.boxes.map((box) => [box.key, box.parent]));
  const inside = ctx.boxes.filter((box) => box.key !== "n0" && box.left <= at.x && at.x < box.left + box.width && box.top <= at.y && at.y < box.top + box.height);

  return inside.some((a) => inside.some((b) => a.key !== b.key && !isAncestor(parents, a.key, b.key) && !isAncestor(parents, b.key, a.key)));
}

function command(ctx: Ctx, name: string, extra: Partial<Last> = {}): Plan {
  return { steps: [{ step: "call", fn: `scxDo.${name}` }], last: { ...ctx.base, cmd: name, ...extra } };
}

function planTap(ctx: Ctx, at: Point, burst: number, edge: boolean): Plan {
  const key = presserAt(ctx.view, ctx.spec, at.x, at.y);
  const handler = key === null ? "none" : handlerOf(ctx.spec, key);
  // A handler that removes its own node ends the burst: the records after it find the node gone.
  const count = handler === "removeSelf" ? 1 : burst;
  const presses = key !== null && handler !== "none" ? Array.from({ length: count }, () => key) : [];
  const cover = [key === null ? "tap:off-node" : "tap:on-node"];

  if (burst > 1) cover.push("tap:burst");

  if (edge) cover.push("tap:edge");

  if (overlaps(ctx, at)) cover.push("tap:overlap");
  const step: Step = { step: "pointer", action: "tap", x: at.x, y: at.y };

  // A tap is a down and an up: its down replaces the press that was held (engine/tree/src/pointer_router.cc), so nothing is held after it.
  // Every Pressable listens, with or without a handler (packages/primitives), so only a tap with no Pressable at or above it makes no record.
  return { steps: [burst > 1 ? { ...step, burst } : step], last: { ...ctx.base, presses, idle: key === null, cover }, held: null };
}

/** The handlers that can run a thousand times over: they neither throw, remove, add nodes nor arm timers. */
const FLOODABLE: readonly string[] = ["style", "text"];

function planFlood(ctx: Ctx, action: Extract<Act, { op: "flood" }>): Plan {
  const safe = new Set(ctx.spec.nodes.filter((node) => node.kind === "Pressable" && FLOODABLE.includes(node.handler)).map((node) => node.key));

  const targets = ctx.boxes.flatMap((box) => {
    const at = pointOf(box, "centre");
    const key = safe.has(box.key) ? presserAt(ctx.view, ctx.spec, at.x, at.y) : null;

    return key !== null && safe.has(key) ? [{ at, key }] : [];
  });

  const target = targets[action.pick % Math.max(1, targets.length)];

  if (target === undefined) return { steps: [], last: ctx.base };
  const step: Step = { step: "pointer", action: "tap", x: target.at.x, y: target.at.y, burst: action.taps };

  return { steps: [step], last: { ...ctx.base, flood: { key: target.key, taps: action.taps }, cover: ["tap:flood"] }, held: null };
}

function planDown(ctx: Ctx, action: Extract<Act, { op: "down" }>): Plan {
  const at = pickPoint(ctx, action.pick, action.place);

  return { steps: [{ step: "pointer", action: "down", ...at }], last: { ...ctx.base, presses: [] }, held: { key: presserAt(ctx.view, ctx.spec, at.x, at.y) } };
}

function planUp(ctx: Ctx, action: Extract<Act, { op: "up" }>): Plan {
  const at = pickPoint(ctx, action.pick, action.place);
  const key = presserAt(ctx.view, ctx.spec, at.x, at.y);
  const down = ctx.model.held?.key ?? null;
  const handler = key === null ? "none" : handlerOf(ctx.spec, key);
  const presses = down !== null && key === down && handler !== "none" ? [key] : [];
  const gone = down !== null && !ctx.boxes.some((each) => each.key === down);
  const cover = [...(gone ? ["tap:on-removed"] : []), ...(down === key ? [] : ["tap:press-ends-elsewhere"])];

  return { steps: [{ step: "pointer", action: "up", ...at }], last: { ...ctx.base, presses, cover }, held: null };
}

function planRemove(ctx: Ctx, action: Extract<Act, { op: "remove" }>): Plan {
  const candidates = ctx.boxes.filter((each) => each.key !== "n0");
  const target = candidates[action.pick % Math.max(1, candidates.length)];

  return target === undefined ? { steps: [], last: ctx.base } : command(ctx, `remove_${target.key}`);
}

function planWait(ctx: Ctx, action: Extract<Act, { op: "wait" }>): Plan {
  const idle = liveTimers(ctx.view.log).length === 0;

  return { steps: [{ step: "wait", ms: action.ms }], last: { ...ctx.base, wait: true, idle }, wait: action.ms };
}

function planSet(ctx: Ctx, action: Extract<Act, { op: "set" }>): Plan {
  return command(ctx, `set_${action.label}_${action.delay}_${action.mode}_${action.after}`);
}

function planFrame(ctx: Ctx): Plan {
  const zero = liveTimers(ctx.view.log).some((timer) => timer.armed.mode === "i" && timer.armed.delay === 0);

  return { steps: [{ step: "frame" }], last: { ...ctx.base, frame: true, cover: zero ? ["timer:frame-zero-interval"] : [] } };
}

/** The plan of one action, from the View the first host showed before it. */
export function plan(model: Model, view: View, action: Planned): Plan {
  if (model.spec === null) throw new Error("an action before the mount");
  const boxes = aliveKeys(view);
  const handled = boxes.filter((each) => (handlerOf(model.spec ?? { nodes: [] }, each.key) !== "none"));
  const base: Last = { op: action.op, logFrom: view.log.length, presses: null, cmd: null, wait: false, idle: false, probe: false, cover: [] };
  const ctx: Ctx = { model, spec: model.spec, view, boxes, handled, base };

  switch (action.op) {
    case "tap":
      return planTap(ctx, pickPoint(ctx, action.pick, action.place), action.burst, action.place !== "centre");
    case "flood":
      return planFlood(ctx, action);
    case "tapAt":
      return planTap(ctx, { x: action.x, y: action.y }, 1, false);
    case "down":
      return planDown(ctx, action);
    case "up":
      return planUp(ctx, action);
    case "remove":
      return planRemove(ctx, action);
    case "wait":
      return planWait(ctx, action);
    case "set":
      return planSet(ctx, action);
    case "clear":
      return command(ctx, `clear_${action.label}`);
    case "frame":
      return planFrame(ctx);
    case "now":
      return command(ctx, "now", { probe: true });
  }
}
