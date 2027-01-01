import { assert } from "@anomaly/tear/mbt";

import type { Line, Seen } from "../hosts/services-host.ts";

/**
 * The promises of the service bridge (D-74; plans/launcher-l1-design.md, section 4), read from what one run did, line by line. Nothing
 * here decides the order of events: a call is `waiting`, `running` or over because a line said so.
 *
 *  - service-settles-once: a call is delivered once at most, to somebody who waits, and is settled once. An answer that is there when
 *    the frame thread looks counts, also after the deadline. After a drain no call of a living script is open.
 *  - service-own-session: what a script is given answers a call of its own.
 *  - service-keeps-order: an answer is that of its own call. Calls begin in the order they were made, and the answers of one service
 *    arrive in it. A timeout or a cancel settles its own call at its own time, so it may overtake.
 *  - service-busy-only-when-held: a call is refused as busy exactly while a call that ran out of time, or one that waited for it,
 *    holds the thread.
 *  - service-writes-at-close: when the thread ends by itself, every call that waited at the close has run.
 *  - service-wakes: an answer that somebody waits for wakes the loop, and nothing does after the close.
 *  - service-cancelled-never-runs: a call that was taken back before it began never begins.
 *  - service-ids-rise: the host does not take an id twice.
 *  - service-counts: the counts of the run's report are those of its lines.
 */

const REFUSED = { none: 0, busy: 5, closing: 8, broken: 9 } as const;

type Step = Extract<Line, { type: "step" }>;

type App<K extends string> = Extract<Line, { type: "app"; js: K }>;

type Call = {
  /** Its place among all calls of the run. */
  readonly order: number;
  readonly session: number;
  /** The thread was held when it was taken. */
  readonly whileHeld: boolean;
  name: string;
  service: string;
  took: boolean;
  /** The outbox took its answer. */
  answered: boolean;
  timedOut: boolean;
  /** Cancelled, or its session is gone. */
  forgotten: boolean;
  /** It was taken back and had not begun. */
  takenBack: boolean;
  cancelAsked: boolean;
  deliveries: number;
  settled: string[];
};

/** The script writes the name after the call was taken, and the service thread may have moved before that. */
function titleOf(call: Call): string {
  return call.name === "" ? `number ${call.order}` : call.name;
}

const COMPLETE = new Set(["ok", "own", "stopped", "internal"]);

function keyOf(session: number, id: number): string {
  return `${session}:${id}`;
}

/** The name of the call that an answer was made for, or undefined when its text does not say. */
function nameIn(line: App<"delivered">): string | undefined {
  if (line.ok) {
    // SAFETY: an answer of `work` is the name it was given.
    return JSON.parse(line.text) as string;
  }

  const { code, message } = failureIn(line);

  return code === "own" || code === "stopped" ? message : undefined;
}

function failureIn(line: App<"delivered">): { readonly code: string; readonly message: string } {
  // SAFETY: the engine writes every failure as {code, message} (services::failure_text).
  return JSON.parse(line.text) as { readonly code: string; readonly message: string };
}

function codeIn(line: App<"delivered">): string {
  return line.ok ? "ok" : failureIn(line).code;
}

class Judge {
  readonly labels = new Set<string>();
  private readonly calls = new Map<string, Call>();
  /** The session of each script, known from its first call. */
  private readonly sessions = new Map<number, number>();
  private readonly broken = new Set<number>();
  private script = 1;
  /** A script that is loading, which may still fail. */
  private loading = 0;
  private running: Call | undefined;
  private held = false;
  private closing = false;
  private waited = false;
  private closed = false;
  private woke = false;
  private late = 0;

  private lastQueued = "";
  private lastTook = 0;
  private readonly lastAnswered = new Map<string, number>();
  /** Where the frame thread is between two of its steps, for the coverage labels. */
  private inside = "";
  private insideCall: Call | undefined;

  private call(step: Step): Call {
    const call = this.calls.get(keyOf(step.session, step.id));

    if (call === undefined) throw new Error(`no call ${keyOf(step.session, step.id)} at ${step.at}`);

    return call;
  }

  private ofSession(session: number): Call[] {
    return [...this.calls.values()].filter((call) => call.session === session);
  }

  /** The calls that are in the queue: nobody has taken them out of it, and no one took them back. */
  private waiting(): Call[] {
    return [...this.calls.values()].filter((call) => call.service !== "framed" && !call.took && !call.takenBack && !call.forgotten && !call.timedOut);
  }

  private label(name: string): void {
    this.labels.add(`service:${name}`);
  }

  /** The labels are what a run reached: that the service thread moved while the frame thread stood between two halves of something. */
  private moved(what: string, call: Call): void {
    if (this.inside === "") return;
    this.label(`${what}-inside-${this.inside}`);

    if (call === this.insideCall) this.label(`same-call-inside-${this.inside}`);
  }

  private readonly steps = new Map<string, (step: Step) => void>(Object.entries({
    queued: (step) => {
      this.lastQueued = keyOf(step.session, step.id);
      this.calls.set(this.lastQueued, { order: this.calls.size + 1, session: step.session, whileHeld: this.held, name: "", service: "", took: false, answered: false, timedOut: false, forgotten: false, takenBack: false, cancelAsked: false, deliveries: 0, settled: [] });
      this.inside = "queued";
    },
    took: (step) => {
      const call = this.call(step);

      assert(!call.takenBack, "service-cancelled-never-runs", `call ${call.name} began after it was taken back`);
      assert(call.order > this.lastTook, "service-keeps-order", `call ${call.name} began after a call that was made later`);
      this.lastTook = call.order;
      call.took = true;
      this.running = call;
      this.moved("began", call);
    },
    free: () => {
      this.running = undefined;
      this.held = false;
      this.woke = false;
    },
    answered: (step) => this.answered(this.call(step)),
    done: () => {
      if (this.waited) return;
      const lost = this.waiting().map((call) => call.name);

      assert(lost.length === 0, "service-writes-at-close", `the thread ended and never ran ${lost.join(", ")}`);
    },
    "timed-out": (step) => {
      const call = this.call(step);

      call.timedOut = true;
      this.inside = "timeout";
      this.insideCall = call;
      this.label("timeout");
    },
    marked: (step) => {
      const call = this.call(step);

      if (this.running !== undefined && (this.running === call || !call.took)) this.held = true;

      if (!call.took) call.takenBack = true;

      if (call.took && this.running !== undefined && this.running !== call) this.label("next-runs-at-timeout");
      this.leave();
    },
    forgotten: (step) => {
      const calls = step.id === 0 ? this.ofSession(step.session) : [this.call(step)];

      for (const call of calls) call.forgotten = true;
      this.inside = step.id === 0 ? "closed-session" : "cancel";
      this.insideCall = step.id === 0 ? this.running : calls[0];
    },
    finishing: () => {
      this.closing = true;
      this.inside = "finishing";

      if (this.waiting().length > 0) this.label("waiting-at-close");
    },
    closing: () => {
      this.closing = true;
      this.waited = true;
      this.inside = "closing";

      if (this.running !== undefined) this.label("hung-at-close");
    },
  }));

  private leave(): void {
    this.inside = "";
    this.insideCall = undefined;
  }

  private answered(call: Call): void {
    const wanted = !call.timedOut && !call.forgotten && !this.closed;

    assert(this.woke || !wanted, "service-wakes", `the answer of call ${titleOf(call)} woke nobody`);
    call.answered = wanted;
    this.moved("answered", call);

    if (wanted) return;
    this.late += 1;
    this.label(this.closed ? "late-after-close" : "late");
  }

  private called(line: App<"called">): void {
    const framed = line.service === "framed";
    const call = line.refusal === REFUSED.none ? this.calls.get(this.lastQueued) : undefined;
    const held = !framed && (call === undefined ? this.held : call.whileHeld);

    const expected = (): number => {
      if (this.broken.has(line.run)) return REFUSED.broken;

      if (this.closing) return REFUSED.closing;

      return held ? REFUSED.busy : REFUSED.none;
    };

    assert(line.refusal === expected(), "service-busy-only-when-held", `call ${line.name} got the refusal ${line.refusal}, not ${expected()}: a call over its time ${held ? "holds" : "does not hold"} the thread`);
    this.leave();

    if (line.refusal === REFUSED.busy) this.label("busy");

    if (call === undefined) return;
    call.name = line.name;
    call.service = line.service;
    this.sessions.set(line.run, call.session);

    if (framed) this.label("frame-lane");
  }

  private delivered(line: App<"delivered">): void {
    const call = this.calls.get(keyOf(this.sessions.get(line.run) ?? 0, line.id));

    this.ownAnswer(line, call);

    if (call === undefined) return;
    call.deliveries += 1;
    assert(call.deliveries === 1 && line.waited, "service-settles-once", `call ${call.name} was given answer ${call.deliveries} (${codeIn(line)}), and ${line.waited ? "somebody" : "nobody"} waited for it`);

    if (!COMPLETE.has(codeIn(line))) return;
    assert(call.order > (this.lastAnswered.get(call.service) ?? 0), "service-keeps-order", `the answer of ${call.name} came after that of a later call to ${call.service}`);
    this.lastAnswered.set(call.service, call.order);
  }

  /** What a script is given is the answer of the call that it has that id for. */
  private ownAnswer(line: App<"delivered">, call: Call | undefined): void {
    const name = nameIn(line);
    const own = `${line.run}/`;

    assert(line.run === this.script && (name === undefined || name.startsWith(own)), "service-own-session", `script ${line.run} (the living one is ${this.script}) was given the answer of ${name ?? "a call"}`);
    assert(call !== undefined, "service-own-session", `script ${line.run} was given an answer with the id ${line.id}, which it never used`);
    assert(name === undefined || name === call?.name, "service-keeps-order", `call ${call?.name ?? ""} was given the answer of ${name ?? ""}`);
  }

  private named(name: string): Call | undefined {
    return [...this.calls.values()].find((call) => call.name === name);
  }

  private readonly app = {
    called: (line) => this.called(line),
    delivered: (line) => this.delivered(line),
    settled: (line) => {
      const call = this.named(line.name);

      call?.settled.push(line.code);
      assert((call?.settled.length ?? 1) === 1, "service-settles-once", `call ${line.name} was settled more than once: ${call?.settled.join(", ") ?? ""}`);
    },
    cancelled: (line) => {
      const call = this.named(line.name);

      if (call !== undefined) call.cancelAsked = true;
      this.label("cancel");
    },
    again: (line) => {
      assert(line.result === "TypeError", "service-ids-rise", `the host said ${line.result} to an id that was used before`);
      this.label("again");
    },
    broke: (line) => {
      this.broken.add(line.run);
      this.label("broken");
    },
  } satisfies { [K in Extract<Line, { type: "app" }>["js"]]: (line: App<K>) => void };

  /** The end of an operation: what it took back is out of the queue now. */
  private end(): void {
    this.leave();

    for (const call of this.calls.values()) {
      assert(!(call.answered && call.timedOut), "service-settles-once", `call ${titleOf(call)} had its answer when its time was up, and was settled as timed out`);

      if (call.forgotten && !call.took && !this.closing) call.takenBack = true;

      if (!call.cancelAsked) continue;
      assert(call.settled.length === 1, "service-settles-once", `call ${call.name} was cancelled and its promise is open`);
    }
  }

  private drained(): void {
    const session = this.sessions.get(this.script) ?? 0;

    if (this.closing || this.broken.has(this.script)) return;
    const open = this.ofSession(session).filter((call) => call.name !== "" && call.settled.length === 0);

    assert(open.length === 0, "service-settles-once", `nothing is left to do, and these calls are open: ${open.map((call) => call.name).join(", ")}`);
    this.label("drained");
  }

  private reload(ok: boolean): void {
    this.loading += 1;
    this.label(ok ? "reload" : "failed-reload");

    if (ok) this.script = this.loading + 1;
  }

  line(line: Line): void {
    switch (line.type) {
      case "step":
        this.steps.get(line.at)?.(line);
        break;
      case "app": {
        // SAFETY: the handler of a line is the one with its own name.
        const handle = this.app[line.js] as (of: typeof line) => void;

        handle(line);
        break;
      }

      case "wake":
        assert(!this.closed, "service-wakes", "the window was woken after the outbox had closed");
        this.woke = true;
        break;
      case "reload":
        this.reload(line.ok);
        break;
      case "closed":
        this.closed = true;
        break;
      case "drained":
        this.drained();
        break;
      case "end":
        this.end();
        break;
      case "text":
        throw new Error(`the program wrote ${line.text ?? ""}`);
      default:
        break;
    }
  }

  stats({ thread, calls, late }: Seen["stats"]): void {
    const worked = [...this.calls.values()].some((call) => call.service !== "framed");
    const expected = { thread: worked, calls: this.calls.size, late: this.late };

    assert(thread === expected.thread && calls === expected.calls && late === expected.late, "service-counts", `the report says ${JSON.stringify({ thread, calls, late })}, and the run had ${JSON.stringify(expected)}`);
  }
}

/** Holds a run against every rule, and gives the labels of what it reached. */
export function judge(seen: Seen): ReadonlySet<string> {
  const run = new Judge();

  for (const line of seen.lines) run.line(line);

  // At the end of a run: a wrong count is often the trace of a fault that another rule names better.
  if (seen.lines.some((line) => line.type === "drained")) run.stats(seen.stats);

  return run.labels;
}
