/**
 * A virtual clock for the E2E page (Phase 2 M5): setTimeout, setInterval, clearTimeout, clearInterval and performance.now
 * that move only when the page says so, with the rules of engine/runtime/src/timers.cc, so a script's `wait 500` runs the same
 * timers as native `--at 500` and the dump matches. Rules, as the native ones:
 *
 *  - timers run by due time, then creation order; one pass runs the timers that existed when it began, so a timer set during
 *    the pass (even with delay 0) waits for the next pass;
 *  - an interval is armed again before its callback runs, with a new sequence number;
 *  - a timer set more than five levels deep inside timer callbacks waits at least 4 ms;
 *  - the callback must be a function (a string is a TypeError); NaN and negative delays are 0; delays clamp at 2^31 - 1;
 *  - a callback that throws is recorded and the others still run; microtasks drain after every callback.
 */

const MAX_DELAY_MS = 2147483647;
const NESTING_CLAMP_LEVEL = 5;
const NESTED_MIN_DELAY_MS = 4;
const MAX_TIMER_PASSES = 1000;
const MICROTASK_ROUNDS = 6;

/** What an app passes on to its timer callback. */
type TimerArgument = string | number | boolean | object | null | undefined;

type TimerCallback = (...args: readonly TimerArgument[]) => void;

type Timer = {
  readonly id: number;
  seq: number;
  due: number;
  readonly interval: number | undefined;
  nesting: number;
  readonly callback: TimerCallback;
  readonly args: readonly TimerArgument[];
};

function delayOf(value: number | undefined): number {
  const number = Number(value);

  if (Number.isNaN(number) || number <= 0) return 0;

  return Math.min(Math.trunc(number), MAX_DELAY_MS);
}

function delayFor(delay: number, level: number): number {
  return level > NESTING_CLAMP_LEVEL ? Math.max(delay, NESTED_MIN_DELAY_MS) : delay;
}

async function drainMicrotasks(): Promise<void> {
  for (let round = 0; round < MICROTASK_ROUNDS; round += 1) await Promise.resolve();
}

export class VirtualClock {
  private time = 0;
  private nextId = 1;
  private nextSeq = 0;
  private runningLevel = 0;
  private timers: Timer[] = [];
  /** Errors thrown by callbacks, in order. */
  readonly errors: string[] = [];

  now(): number {
    return this.time;
  }

  private add(callback: TimerCallback, delay: number | undefined, args: readonly TimerArgument[], repeat: boolean): number {
    if (!(callback instanceof Function)) throw new TypeError("a timer expects a function (a string is never evaluated)");
    const level = this.runningLevel + 1;
    const wait = delayFor(delayOf(delay), level);
    const id = this.nextId;

    this.nextId += 1;
    this.timers.push({ id, seq: this.nextSeq, due: this.time + wait, interval: repeat ? wait : undefined, nesting: level, callback, args });
    this.nextSeq += 1;

    return id;
  }

  private cancel(id: number | undefined): void {
    const wanted = Math.trunc(Number(id));

    this.timers = this.timers.filter((timer) => timer.id !== wanted);
  }

  /** Puts the five functions on `target` and returns what puts the old ones back. */
  install(target: typeof globalThis): () => void {
    const saved = { setTimeout: target.setTimeout, setInterval: target.setInterval, clearTimeout: target.clearTimeout, clearInterval: target.clearInterval };
    const savedNow = target.performance.now;

    Object.assign(target, {
      setTimeout: (callback: TimerCallback, delay?: number, ...args: TimerArgument[]) => this.add(callback, delay, args, false),
      setInterval: (callback: TimerCallback, delay?: number, ...args: TimerArgument[]) => this.add(callback, delay, args, true),
      clearTimeout: (id?: number) => this.cancel(id),
      clearInterval: (id?: number) => this.cancel(id),
    });
    Object.defineProperty(target.performance, "now", { value: () => this.time, configurable: true, writable: true });

    return () => {
      Object.assign(target, saved);
      Object.defineProperty(target.performance, "now", { value: savedNow, configurable: true, writable: true });
    };
  }

  nextDue(): number | undefined {
    return this.timers.reduce<number | undefined>((earliest, timer) => (earliest === undefined || timer.due < earliest ? timer.due : earliest), undefined);
  }

  private pick(limit: number): Timer | undefined {
    let best: Timer | undefined;

    for (const timer of this.timers) {
      if (timer.seq >= limit || timer.due > this.time) continue;

      if (best === undefined || timer.due < best.due || (timer.due === best.due && timer.seq < best.seq)) best = timer;
    }

    return best;
  }

  /** One pass: the timers due now that existed when it began. Returns how many ran. */
  private async runDue(): Promise<number> {
    const limit = this.nextSeq;
    let ran = 0;

    for (let picked = this.pick(limit); picked !== undefined; picked = this.pick(limit)) {
      const level = picked.nesting;

      if (picked.interval === undefined) {
        this.timers = this.timers.filter((timer) => timer !== picked);
      } else {
        picked.seq = this.nextSeq;
        this.nextSeq += 1;
        picked.nesting = level + 1;
        picked.due = this.time + delayFor(picked.interval, level + 1);
      }

      this.runningLevel = level;

      try {
        picked.callback(...picked.args);
      } catch (failure) {
        this.errors.push(failure instanceof Error ? failure.message : String(failure));
      }

      this.runningLevel = 0;
      ran += 1;
      await drainMicrotasks();
    }

    return ran;
  }

  /** Runs the timers due by `target`, moving the clock to each, then to `target`. `pump` is the rest of the frame (apply). */
  async advanceTo(target: number, pump: () => Promise<void>): Promise<void> {
    for (let round = 0; round < MAX_TIMER_PASSES; round += 1) {
      const due = this.nextDue();

      if (due === undefined || due > target) break;
      this.time = Math.max(this.time, due);
      await this.runDue();
      await pump();
    }

    const left = this.nextDue();

    if (left !== undefined && left <= target) throw new Error(`${MAX_TIMER_PASSES} timer passes ran and more are due: the timers do not settle`);
    this.time = Math.max(this.time, target);
  }

  /** One frame at the clock's time: one pass over the due timers, then the rest of the frame. */
  async frame(pump: () => Promise<void>): Promise<void> {
    await this.runDue();
    await pump();
  }

  /** Runs what is due now, and what that sets, until nothing is. */
  runIdle(pump: () => Promise<void>): Promise<void> {
    return this.advanceTo(this.time, pump);
  }
}
