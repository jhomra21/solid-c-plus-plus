import type { AppLine } from "./input-spec.ts";

/**
 * What the models of T3 ask of an app's log (tools/tear/README.md, T3). Every function reads the log the app wrote and nothing of the
 * engine: there is no second timer queue here, only the app's own lines, in the order it wrote them. Each returns a message that
 * names the lines it saw, or undefined when the rule holds.
 *
 * Ways a rule can be wrong: a line the app never wrote is expected (each rule is written for the fields input-app.tsx logs: `set`
 * has id, delay and mode; `fire` has id and arm, the number of the line that armed it; `clear` has id and known), and a bound that
 * is not one (a timer armed deep in callbacks waits at least 4 ms, so only `nothingOverdue` allows for it).
 */

const NESTED_MIN_MS = 4;
const INTERVAL_CLAMP_FIRES = 5;

/** A longer delay waits this long (engine/runtime/include/scx/runtime/timers.h). */
const MAX_DELAY_MS = 2_147_483_647;

function describe(line: AppLine): string {
  return `#${line.n} ${line.k} ${line.label ?? ""} id ${line.id ?? "?"} at ${line.t}`;
}

/** The numbers of the lines a log has: a gap or a repeat means a line was lost on its way out. */
export function logIsTotal(log: readonly AppLine[]): string | undefined {
  const bad = log.find((line, at) => line.n !== at);

  return bad === undefined ? undefined : `line ${log.indexOf(bad)} of the log has the number ${bad.n}`;
}

/** The fire lines in the order the app wrote them are increasing in (time, arming position). */
export function timerOrder(log: readonly AppLine[]): string | undefined {
  const fires = log.filter((line) => line.k === "fire");

  for (const [at, line] of fires.entries()) {
    const before = fires[at - 1];

    if (before === undefined) continue;
    const late = line.t < before.t || (line.t === before.t && (line.arm ?? 0) <= (before.arm ?? 0));

    if (late) return `timer-order: ${describe(line)} (armed at #${line.arm}) ran after ${describe(before)} (armed at #${before.arm})`;
  }

  return undefined;
}

type Armed = { readonly id: number; readonly delay: number; readonly mode: "t" | "i" };

function armedOf(log: readonly AppLine[]): Map<number, Armed> {
  const armed = new Map<number, Armed>();

  for (const line of log) {
    if (line.k === "set") armed.set(line.id ?? -1, { id: line.id ?? -1, delay: line.delay ?? 0, mode: line.mode ?? "t" });
  }

  return armed;
}

/** A timer runs no sooner than the time it was armed at plus the delay it asked for. */
export function neverEarly(log: readonly AppLine[]): string | undefined {
  const armed = armedOf(log);
  const lines = new Map(log.map((line) => [line.n, line]));

  for (const line of log.filter((each) => each.k === "fire")) {
    const set = armed.get(line.id ?? -1);
    const from = lines.get(line.arm ?? -1);

    if (set === undefined || from === undefined) return `never-early: ${describe(line)} has no arming line #${line.arm}`;

    const due = from.t + Math.min(set.delay, MAX_DELAY_MS);

    if (line.t < due) return `never-early: ${describe(line)} ran ${due - line.t} ms early (armed at ${from.t} for ${set.delay} ms)`;
  }

  return undefined;
}

/** After a clear of a known id, that id never fires. */
export function clearedNeverFires(log: readonly AppLine[]): string | undefined {
  const cleared = new Map<number, AppLine>();

  for (const line of log) {
    if (line.k === "clear" && line.known === true) cleared.set(line.id ?? -1, line);
    const clear = line.k === "fire" ? cleared.get(line.id ?? -1) : undefined;

    if (clear !== undefined) return `cleared-never-fires: ${describe(line)} ran after the clear at #${clear.n} (time ${clear.t})`;
  }

  return undefined;
}

type Live = { readonly armed: Armed; readonly from: AppLine; readonly fires: number };

/** A timeout is spent by its fire; an interval stays, counted. */
function fired(live: Map<number, Live>, set: Armed, line: AppLine): void {
  const id = line.id ?? -1;

  if (set.mode === "i") live.set(id, { armed: set, from: line, fires: (live.get(id)?.fires ?? 0) + 1 });
  else live.delete(id);
}

function applyLine(live: Map<number, Live>, armed: ReadonlyMap<number, Armed>, line: AppLine): void {
  const id = line.id ?? -1;
  const set = armed.get(id);

  if (set === undefined) return;

  if (line.k === "set") live.set(id, { armed: set, from: line, fires: 0 });
  else if (line.k === "fire") fired(live, set, line);
  else if (line.k === "clear" && line.known === true) live.delete(id);
}

/** The timers the log says are still waiting: set, not cleared, and (a timeout) not fired. An interval's arming line is its last fire. */
export function liveTimers(log: readonly AppLine[]): readonly Live[] {
  const armed = armedOf(log);
  const live = new Map<number, Live>();

  for (const line of log) applyLine(live, armed, line);

  return [...live.values()];
}

/** Whether the engine may have made this timer wait 4 ms or more: armed inside a callback, or an interval that has run five times. */
function maybeClamped(log: readonly AppLine[], timer: Live): boolean {
  const first = timer.armed.mode === "i" ? log.find((line) => line.k === "set" && line.id === timer.armed.id) : timer.from;

  return log[(first?.n ?? 0) - 1]?.k === "fire" || timer.fires >= INTERVAL_CLAMP_FIRES;
}

/** After a wait that ended at `clock`, no timer the log says is live is due at or before it. */
export function nothingOverdue(log: readonly AppLine[], clock: number): string | undefined {
  for (const timer of liveTimers(log)) {
    const asked = Math.min(timer.armed.delay, MAX_DELAY_MS);
    const wait = maybeClamped(log, timer) ? Math.max(asked, NESTED_MIN_MS) : asked;

    if (timer.from.t + wait <= clock) return `nothing-overdue: timer ${timer.armed.id} armed at ${timer.from.t} for ${timer.armed.delay} ms was left unrun with the clock at ${clock}`;
  }

  return undefined;
}

/** How many calls of the app threw: a handler that throws and a timer callback that throws. */
export function throwsOf(log: readonly AppLine[]): number {
  return log.filter((line) => (line.k === "press" && line.h === "throw") || (line.k === "fire" && line.th === true)).length;
}

/** A press of a node after the line that removed it. */
export function removedNeverRuns(log: readonly AppLine[]): string | undefined {
  const gone = new Set<string>();

  for (const line of log) {
    for (const key of line.k === "removed" ? (line.keys ?? []) : []) gone.add(key);

    if (line.k === "press" && gone.has(line.key ?? "")) return `removed-never-runs: the handler of ${line.key} ran at #${line.n}, after the node was removed`;
  }

  return undefined;
}

/** In the lines of one frame, no timer runs twice and none armed in the frame runs. */
export function oncePerFrame(fresh: readonly AppLine[]): string | undefined {
  const ran = new Set<number>();
  const armed = new Set<number>();

  for (const line of fresh) {
    if (line.k === "set") armed.add(line.id ?? -1);

    if (line.k !== "fire") continue;

    if (ran.has(line.id ?? -1)) return `once-per-frame: ${describe(line)} ran twice in one frame`;

    if (armed.has(line.id ?? -1)) return `once-per-frame: ${describe(line)} ran in the frame that armed it`;
    ran.add(line.id ?? -1);
  }

  return undefined;
}

/** Whether two different timers fired at one time, one after the other (a label of the coverage). */
export function hasTie(log: readonly AppLine[]): boolean {
  const fires = log.filter((line) => line.k === "fire");

  return fires.some((line, at) => at > 0 && fires[at - 1]?.t === line.t && fires[at - 1]?.id !== line.id);
}
