import { assert } from "@anomaly/tear/mbt";

import { normalized } from "../hosts/observe.ts";
import { aliveKeys } from "./input-plan.ts";
import { clearedNeverFires, hasTie, liveTimers, logIsTotal, neverEarly, nothingOverdue, oncePerFrame, removedNeverRuns, throwsOf, timerOrder } from "./input-rules.ts";

import type { AppLine } from "./input-spec.ts";
import type { Model } from "./input-plan.ts";
import type { View } from "../hosts/session.ts";

/**
 * The rules of T3 (tools/tear/README.md), read from one host's View at a step boundary, and the comparison of the hosts. Each rule has
 * the name its assertion fails with; a rule returns a message or undefined. The same rules run for the input and the timers model.
 *
 * Ways it can be wrong: a rule is read inside a step (the checks run only at the boundary, from the View the host gave after the
 * step), and a rule that is lenient for one engine (every rule is the same assertion on every backend; [throw-once] asks for exactly one
 * report per throw on WebAssembly and native alike).
 */

type Ctx = { readonly side: string; readonly view: View; readonly model: Model; readonly fresh: readonly AppLine[] };

type Rule = { readonly name: string; readonly check: (ctx: Ctx) => string | undefined };

function commandRan(ctx: Ctx): string | undefined {
  const cmd = ctx.model.last.cmd;

  if (cmd === null || ctx.fresh.some((line) => line.k === "cmd" && line.name === cmd)) return undefined;

  return `the command ${cmd} wrote no cmd line (log from #${ctx.model.last.logFrom}: ${JSON.stringify(ctx.fresh)})`;
}

function pressIsTheHit(ctx: Ctx): string | undefined {
  const want = ctx.model.last.presses;
  const pressed = ctx.fresh.filter((line) => line.k === "press").map((line) => line.key ?? "");

  if (want === null || JSON.stringify(pressed) === JSON.stringify(want)) return undefined;

  return `after ${ctx.model.last.op} the boxes say the presses are ${JSON.stringify(want)} and the app ran ${JSON.stringify(pressed)}`;
}

/** Every tap of a flood runs the handler or is counted as dropped, and nothing is dropped otherwise. */
function overflowCounted(ctx: Ctx): string | undefined {
  const { flood } = ctx.model.last;
  const dropped = ctx.view.dropped ?? 0;

  if (flood === undefined) return dropped === 0 ? undefined : `${ctx.model.last.op} dropped ${dropped} record(s)`;
  const presses = ctx.fresh.filter((line) => line.k === "press");
  const stray = presses.find((line) => line.key !== flood.key);

  if (stray !== undefined) return `a flood of taps on ${flood.key} pressed ${stray.key}`;

  if (ctx.view.dropped === undefined || presses.length + dropped === flood.taps) return undefined;

  return `${flood.taps} taps ran ${presses.length} presses and the host counted ${dropped} dropped`;
}

function overdue(ctx: Ctx): string | undefined {
  return ctx.model.last.wait ? nothingOverdue(ctx.view.log, ctx.model.waited) : undefined;
}

function clockIsDriven(ctx: Ctx): string | undefined {
  const { view, model } = ctx;
  const late = view.log.find((line) => line.t > view.clock);

  if (view.clock !== model.waited) return `the clock is ${view.clock} and ${model.waited} ms were waited`;

  if (late !== undefined) return `the app logged time ${late.t} with the clock at ${view.clock}`;
  const probe = model.last.probe ? ctx.fresh.find((line) => line.k === "cmd" && line.name === "now") : undefined;

  return model.last.probe && probe?.t !== model.waited ? `performance.now() was ${probe?.t} and the driven clock is ${model.waited}` : undefined;
}

function idleNoJs(ctx: Ctx): string | undefined {
  return ctx.model.last.idle && ctx.view.jsDelta !== 0 ? `an idle ${ctx.model.last.op} (nothing due, no record) entered JS ${ctx.view.jsDelta} time(s)` : undefined;
}

function pendingCount(ctx: Ctx): string | undefined {
  const live = liveTimers(ctx.view.log).length;

  return (ctx.view.nextTimer === null) === (live === 0) ? undefined : `the host's next timer is ${ctx.view.nextTimer} and the log says ${live} timer(s) wait`;
}

/** The handler errors a host reported: its error count, and the extra ones events.ts writes to the console. */
function throwOnce(ctx: Ctx): string | undefined {
  const throws = throwsOf(ctx.view.log);
  const extra = ctx.view.other.filter((line) => /^error: .*(handler|timer)-throw/u.test(line)).length;
  const reported = ctx.view.errors + extra;

  return reported === throws ? undefined : `${throws} call(s) threw and the host reported ${reported} (${ctx.view.errors} errors, ${extra} extra console errors)`;
}

/** The keys the log says the app built: the spec's, the added ones, less the removed. */
function expectedKeys(ctx: Ctx): ReadonlySet<string> {
  const keys = new Set<string>(ctx.model.spec?.nodes.map((node) => node.key));

  for (const line of ctx.view.log) {
    if (line.k === "added") keys.add(line.key ?? "");

    for (const key of line.k === "removed" ? (line.keys ?? []) : []) keys.delete(key);
  }

  return keys;
}

function treeMatchesLog(ctx: Ctx): string | undefined {
  const expected = expectedKeys(ctx);
  const shown = new Set(aliveKeys(ctx.view).map((box) => box.key));
  const missing = [...expected].filter((key) => !shown.has(key));
  const stray = [...shown].filter((key) => !expected.has(key));

  return missing.length === 0 && stray.length === 0 ? undefined : `the tree lacks ${JSON.stringify(missing)} and shows ${JSON.stringify(stray)} that the log did not build`;
}

const RULES: readonly Rule[] = [
  { name: "log-total", check: (ctx) => logIsTotal(ctx.view.log) },
  { name: "command-ran", check: commandRan },
  { name: "removed-never-runs", check: (ctx) => removedNeverRuns(ctx.view.log) },
  { name: "press-is-the-hit", check: pressIsTheHit },
  { name: "overflow-counted", check: overflowCounted },
  { name: "timer-order", check: (ctx) => timerOrder(ctx.view.log) },
  { name: "never-early", check: (ctx) => neverEarly(ctx.view.log) },
  { name: "cleared-never-fires", check: (ctx) => clearedNeverFires(ctx.view.log) },
  { name: "nothing-overdue", check: overdue },
  { name: "once-per-frame", check: (ctx) => (ctx.model.last.frame === true ? oncePerFrame(ctx.fresh) : undefined) },
  { name: "clock-is-driven", check: clockIsDriven },
  { name: "idle-no-js", check: idleNoJs },
  { name: "pending-count", check: pendingCount },
  { name: "throw-once", check: throwOnce },
  { name: "tree-matches-log", check: treeMatchesLog },
];

/** Every rule on one host's View; the first that fails names itself and the host. */
export function checkSide(side: string, view: View, model: Model): void {
  const ctx: Ctx = { side, view, model, fresh: view.log.filter((line) => line.n >= model.last.logFrom) };

  for (const rule of RULES) {
    const found = rule.check(ctx);

    assert(found === undefined, rule.name, `[${side}] ${found}`);
  }
}

/** The hosts show the same step log, clock, tree and timers; a difference names the two hosts and what differs. */
export function agree(sides: readonly (readonly [string, View])[]): void {
  const first = sides[0];

  for (const [side, view] of sides.slice(1)) {
    const checks: readonly (readonly [string, string, string])[] = [
      ["log", JSON.stringify(first?.[1].log), JSON.stringify(view.log)],
      ["clock", String(first?.[1].clock), String(view.clock)],
      ["tree", normalized(first?.[1].tree ?? "{}"), normalized(view.tree)],
      ["timer pending", String(first?.[1].nextTimer === null), String(view.nextTimer === null)],
    ];

    for (const [what, a, b] of checks) assert(a === b, "backends-agree", `${first?.[0]} and ${side} differ in the ${what}:\n  ${first?.[0]}: ${a.slice(0, 600)}\n  ${side}: ${b.slice(0, 600)}`);
  }
}

function clearLabels(log: readonly AppLine[]): readonly string[] {
  return log.flatMap((line, at) => {
    if (line.k !== "clear") return [];
    const live = liveTimers(log.slice(0, at)).some((timer) => timer.armed.id === line.id);

    return [live ? "timer:clear-live" : "timer:clear-unknown", ...(log[at - 1]?.k === "fire" ? ["timer:clear-in-callback"] : [])];
  });
}

function hugeFired(log: readonly AppLine[]): boolean {
  const huge = new Set(log.flatMap((line) => (line.k === "set" && (line.delay ?? 0) >= 2_147_483_647 ? [line.id] : [])));

  return log.some((line) => line.k === "fire" && huge.has(line.id));
}

function timerLabels(log: readonly AppLine[]): readonly string[] {
  const fires = log.filter((line) => line.k === "fire").length;

  const labels = [
    ...(hasTie(log) ? ["timer:tie"] : []),
    ...(log.some((line) => line.k === "set" && line.delay === 0) ? ["timer:zero-delay"] : []),
    ...(hugeFired(log) ? ["timer:huge-delay-fired"] : []),
    ...(log.some((line) => line.k === "set" && line.mode === "i") && fires >= 2 ? ["timer:interval"] : []),
    ...(log.some((line) => line.k === "set" && line.label?.startsWith("c") === true) ? ["timer:set-in-callback"] : []),
  ];

  return [...labels, ...clearLabels(log)];
}

/** The labels the coverage requirements count: what the action did, and what the log shows. */
export function labelsOf(view: View, model: Model): readonly string[] {
  const handlers = view.log.filter((line) => line.k === "press").map((line) => `handler:${line.h}`);

  return [...new Set([...model.last.cover, ...timerLabels(view.log), ...handlers])];
}
