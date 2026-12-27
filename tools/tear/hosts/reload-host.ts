import { rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { BundleSink } from "../../../packages/cli/src/sink.ts";
import { inputAppBundle } from "./bundle.ts";
import { launchScript } from "./native.ts";
import { openNativeSession } from "./session.ts";

import type { Backend } from "../../e2e/js.ts";
import type { InputSpec } from "../gen/input-spec.ts";
import type { State } from "./native.ts";
import type { Native, Step, View } from "./session.ts";

/**
 * Two generated apps on one `scx-app --drive --dev` child (tools/tear, T4): A is running, and the host writes B's bundle over A's file and
 * asks the child to reload (the `reload-check` step, the same function as the window's --dev deadline). After a reload that worked, a
 * second child (the twin) runs B from the same bytes, started fresh; every later step goes to both. A bundle that fails to load is
 * written too (a syntax error, a top-level throw, a loop, a file cut in half and written directly, with no temp file and rename).
 *
 * Ways it can fail, each with its own message: the binary is not built; the child does not answer (killed after the step limit).
 * A reload that does the wrong thing is not an error of the host: it is in the record the model checks.
 */

export type ReloadKind = "ok" | "syntax" | "throw" | "half" | "loop" | "gone";

/** What one side shows: the tree dump (ids included) and the counts of the engine's state step. */
export type Probe = { readonly tree: string; readonly state: State };

export type ReloadRecord = {
  readonly kind: ReloadKind;
  /** The reload step's status, or "skipped" when this engine cannot run the kind (no watchdog on JavaScriptCore, D-44). */
  readonly status: string;
  /** The size of the bundle file the child says it looked at. */
  readonly bundleBytes: number;
  /** The size of the file the host wrote. */
  readonly wroteBytes: number;
  readonly before: Probe;
  readonly after: Probe;
  /** What the frame renderer kept right after the check (the reload step's `paint`). */
  readonly paint: string;
  /** After a reload that worked and 1000 ms of both clocks: the lines the old app wrote since the reload. */
  readonly oldLines: number;
  readonly heldAtReload: boolean;
  readonly timersAtReload: number;
  readonly snapBefore: boolean;
  /** A reload that failed: the old app ran a command after it and logged it. */
  readonly works: boolean | null;
  /** A reload that worked after a snap: the pictures of the app and of its twin. */
  readonly shots: { readonly app: string; readonly twin: string } | null;
};

export type Seen = {
  readonly phase: "A" | "B";
  readonly view: View;
  readonly probe: Probe;
  readonly twin: { readonly view: View; readonly probe: Probe } | null;
  readonly record: ReloadRecord | null;
};

/** Longer than every delay the generators use (and than a chain of timers that set timers). */
const DRAIN_MS = 1000;
const WATCHDOG_MS = "300";

export class ReloadRig {
  private readonly backend: Backend;
  private readonly source: string;
  private readonly a: string;
  private readonly b: string;
  private readonly specB: InputSpec;
  private readonly app: Native;
  private readonly sink: BundleSink;
  private readonly path: string;
  private twin: Native | undefined;
  private phase: "A" | "B" = "A";
  private record: ReloadRecord | null = null;
  private snapped = false;
  private lastMtime: number;
  private reloadedAt = 0;
  /** Console lines read before the reload that worked: the old app's, which the running app is not judged by. */
  private oldOther = 0;

  private constructor(backend: Backend, source: string, specA: InputSpec, specB: InputSpec, app: Native) {
    this.backend = backend;
    this.source = source;
    this.a = launchScript(JSON.stringify(specA), source, "A");
    this.b = launchScript(JSON.stringify(specB), source, "B");
    this.specB = specB;
    this.app = app;
    this.path = join(app.host.directory, "app.js");
    this.sink = new BundleSink(this.path);
    this.lastMtime = statSync(this.path).mtimeMs;
  }

  static async open(backend: Backend, specA: InputSpec, specB: InputSpec): Promise<ReloadRig> {
    const source = await inputAppBundle();
    const app = await openNativeSession(backend, source, JSON.stringify(specA), { app: "A", dev: true, env: { SCX_WATCHDOG_MS: WATCHDOG_MS } });

    return new ReloadRig(backend, source, specA, specB, app);
  }

  async run(steps: readonly Step[]): Promise<void> {
    this.record = null;
    this.snapped = false;
    await this.app.run(steps);
    await this.twin?.run(steps);
  }

  async snap(): Promise<void> {
    this.record = null;
    await this.app.host.snap();
    await this.twin?.host.snap();
    this.snapped = true;
  }

  private async probe(session: Native): Promise<Probe> {
    return { tree: await session.host.tree(), state: await session.host.state() };
  }

  private bytesOf(kind: ReloadKind): string {
    switch (kind) {
      case "syntax":
        return `${this.b}\n}{ not javascript\n`;
      case "throw":
        return `throw new Error("top-level throw");\n${this.b}`;
      case "loop":
        return `for (;;) {}\n${this.b}`;
      case "half":
        return this.b.slice(0, Math.floor(this.b.length / 2));
      case "gone":
        return "";
      case "ok":
        return this.b;
    }
  }

  /** Half a file is written directly, as an editor or a copy that is not finished would; the rest goes by temp file and rename. */
  private async write(kind: ReloadKind, bytes: string): Promise<void> {
    // A bundle that is not there for a while, as when a build removes it before writing it again.
    if (kind === "gone") {
      rmSync(this.path, { force: true });

      return;
    }

    if (kind === "half") {
      writeFileSync(this.path, bytes);
      this.lastMtime = Math.max(Date.now(), this.lastMtime + 1);
      utimesSync(this.path, this.lastMtime / 1000, this.lastMtime / 1000);

      return;
    }

    await this.sink.write(Buffer.from(bytes));
    this.lastMtime = statSync(this.path).mtimeMs;
  }

  async reload(kind: ReloadKind, held: boolean): Promise<void> {
    const before = await this.probe(this.app);
    const bytes = this.bytesOf(kind);
    const snapBefore = this.snapped;

    if (kind === "loop" && this.backend.name === "jsc") {
      // The same command the other engines run after a failed reload, so every side logs the same lines and the model reads one log position.
      const works = await this.answers();

      this.record = { kind, status: "skipped", bundleBytes: 0, wroteBytes: 0, before, after: before, paint: "none", oldLines: 0, heldAtReload: held, timersAtReload: before.state.timers, snapBefore, works, shots: null };

      return;
    }

    await this.write(kind, bytes);
    const read = await this.app.view();

    this.reloadedAt = read.log.length;
    const reply = await this.app.host.step({ step: "reload-check" });
    const after = await this.probe(this.app);
    const status = reply.status ?? "none";
    const base = { kind, status, bundleBytes: reply.bundleBytes ?? -1, wroteBytes: Buffer.byteLength(bytes), before, after, paint: reply.paint ?? "none", heldAtReload: held, timersAtReload: before.state.timers, snapBefore };

    if (status === "reloaded") {
      this.oldOther = read.other.length;
      this.record = { ...base, ...(await this.afterReload()) };

      return;
    }

    this.record = { ...base, oldLines: 0, works: await this.answers(), shots: null };
  }

  /** A reload that did not happen: the old app must still answer. */
  private async answers(): Promise<boolean> {
    await this.app.run([{ step: "call", fn: "scxDo.now" }]);
    await this.twin?.run([{ step: "call", fn: "scxDo.now" }]);
    const last = (await this.app.view()).log.at(-1);

    return last?.k === "cmd" && last.name === "now" && last.app === this.phase;
  }

  /** The app is B now: its twin starts fresh from the same bytes, the clocks are made equal, and both clocks pass every timer A could have. */
  private async afterReload(): Promise<Pick<ReloadRecord, "oldLines" | "works" | "shots">> {
    const hostClock = (await this.app.host.state()).clock;

    this.twin = await openNativeSession(this.backend, this.source, JSON.stringify(this.specB), { app: "B" });
    const twinClock = (await this.twin.host.state()).clock;

    if (hostClock > twinClock) await this.twin.run([{ step: "wait", ms: hostClock - twinClock }]);
    this.phase = "B";
    await this.app.run([{ step: "wait", ms: DRAIN_MS }]);
    await this.twin.run([{ step: "wait", ms: DRAIN_MS }]);
    const all = (await this.app.view()).log;
    const oldLines = all.slice(this.reloadedAt).filter((line) => line.app === "A").length;
    let shots: ReloadRecord["shots"] = null;

    if (this.snapped) {
      const app = await this.app.host.snap();
      const twin = await this.twin.host.snap();

      shots = { app: app.sha256, twin: twin.sha256 };
    }

    return { oldLines, works: null, shots };
  }

  async seen(): Promise<Seen> {
    const all = await this.app.view();
    const view: View = { ...all, log: all.log.filter((line) => line.app === this.phase), other: all.other.slice(this.oldOther) };
    const twin = this.twin === undefined ? null : { view: await this.twin.view(), probe: await this.probe(this.twin) };

    return { phase: this.phase, view, probe: await this.probe(this.app), twin, record: this.record };
  }

  async close(): Promise<void> {
    await this.twin?.close();
    await this.app.close();
    this.sink.remove();
    rmSync(`${this.path}.tmp`, { force: true });
  }
}
