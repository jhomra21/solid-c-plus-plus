import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { WasmEngine } from "../../../engine/wasm/web/wasm-host.ts";
import { playScript } from "../../../engine/wasm/web/script-player.ts";
import { VirtualClock } from "../../../engine/wasm/web/virtual-clock.ts";
import { SITE } from "../../web/build.ts";
import { fontBytes, sharedFactory } from "./scene.ts";
import { openNativeJson } from "./native.ts";
import { VIEWPORT } from "./wasm.ts";

import type { Backend } from "../../e2e/js.ts";
import type { AppLine } from "../gen/input-spec.ts";
import type { NativeHost, Options } from "./native.ts";

/**
 * One generated input app that stays open across steps (tools/tear, T3): the same bundle on WebAssembly in this process or on a native
 * `scx-app --drive` child. A session takes the steps of the script format (pointer, wait) and `call` of a function of the app, and
 * gives back a View at quiet: the tree dump after layout, every line the app logged, what the host reported, and how many times the
 * engine entered JS since the last view. A model reads Views only; it keeps no timer queue of its own.
 *
 * Ways it can fail, each with its own message: the site or the native binary is not built; a step takes longer than the limit (the
 * native child is killed); the app is not launched (the first view of a session that was not opened).
 */

export type Step =
  | { readonly step: "pointer"; readonly action: "down" | "up" | "tap"; readonly x: number; readonly y: number; readonly burst?: number }
  | { readonly step: "wait"; readonly ms: number }
  | { readonly step: "frame" }
  | { readonly step: "call"; readonly fn: string };

export type View = {
  /** The tree dump after layout (JSON text). */
  readonly tree: string;
  readonly log: readonly AppLine[];
  /** Console lines that are not the app's own log lines (a handler's extra errors), as "level: text". */
  readonly other: readonly string[];
  /** What the host reported for the steps that failed, one entry each: the step's error, as "step: message". */
  readonly reports: readonly string[];
  /** The clock the host drives, in ms. */
  readonly clock: number;
  /** How many times the engine entered JS since the last view. */
  readonly jsDelta: number;
  /** How many failures the host counted: native, the state's error count; WebAssembly, the same count (every failed call, dispatch with a throw and timer callback that threw). */
  readonly errors: number;
  /** When the next timer is due, or null. */
  readonly nextTimer: number | null;
  /** Records the engine's event buffer dropped, and counted, since the last view. Native only: the web host does not report them. */
  readonly dropped?: number;
};

export type Session = {
  readonly name: string;
  run(steps: readonly Step[]): Promise<void>;
  view(): Promise<View>;
  close(): Promise<void>;
};

const ARMED = '{"n":';

const MARK = '{"mark":';

function parseLine(text: string): AppLine | undefined {
  if (!text.startsWith(ARMED)) return undefined;


  // SAFETY: the app writes only JSON objects that start with n, t and k (tools/tear/app/input-app.tsx, log()).
  return JSON.parse(text) as AppLine;
}

type Sink = { readonly level: string; readonly text: string };

function split(lines: readonly Sink[], log: AppLine[], other: string[]): void {
  for (const line of lines) {
    if (line.text.startsWith(MARK)) continue;
    const parsed = parseLine(line.text);

    if (parsed === undefined) other.push(`${line.level}: ${line.text}`);
    else log.push(parsed);
  }
}

export class Native implements Session {
  readonly name: string;
  readonly host: NativeHost;
  private readonly log: AppLine[] = [];
  private readonly other: string[] = [];
  private readonly reports: string[] = [];
  private base = 0;
  private marks = 0;

  constructor(name: string, host: NativeHost) {
    this.name = name;
    this.host = host;
  }

  async run(steps: readonly Step[]): Promise<void> {
    for (const step of steps) {
      const reply = await this.host.attempt({ ...step });

      if (reply.type === "error") this.reports.push(`step: ${reply.message ?? ""}`);
    }
  }

  /** Waits for the lines the app wrote: the child writes them to a pipe of their own, so a marker call is the barrier. */
  private async barrier(): Promise<void> {
    this.marks += 1;
    const wanted = `mark_${this.marks}`;

    await this.host.attempt({ step: "call", fn: `scxDo.${wanted}` });

    for (let waited = 0; waited < 5000; waited += 2) {
      const lines = this.host.takeConsole();

      split(lines, this.log, this.other);

      if (lines.some((line) => line.text.includes(`"mark":"${wanted}"`))) return;
      await Bun.sleep(2);
    }

    throw new Error(`the child's console did not show ${wanted} in 5 s`);
  }

  async view(): Promise<View> {
    const before = await this.host.state();

    await this.barrier();
    // The marker's own entries are counted before the next view, never in this one.
    const after = await this.host.state();
    const jsDelta = (before.jsEntries ?? 0) - this.base;

    this.base = after.jsEntries ?? 0;

    return { tree: await this.host.tree(), log: [...this.log], other: [...this.other], reports: [...this.reports], clock: before.clock, jsDelta, errors: before.errors, nextTimer: before.nextTimer, dropped: this.host.takeDropped() };
  }

  close(): Promise<void> {
    return this.host.close();
  }
}

/** The native session of a backend: a child with the spec in front of the bundle. */
export async function openNativeSession(backend: Backend, bundle: string, specJson: string, options: Options = {}): Promise<Native> {
  const host = await openNativeJson(backend, bundle, specJson, { ...options, trace: true });
  const session = new Native(`native-${backend.name}`, host);

  // The first view's delta starts at what the mount took.
  await session.view();

  return session;
}

/** A plain object of the global that holds what a session swaps while a step runs. */
type Swapped = { log: typeof console.log; error: typeof console.error; warn: typeof console.warn };

class Wasm implements Session {
  readonly name = "wasm";
  private readonly engine: WasmEngine;
  private readonly clock = new VirtualClock();
  private readonly log: AppLine[] = [];
  private readonly other: string[] = [];
  private readonly reports: string[] = [];
  private callErrors = 0;
  private entries = 0;

  constructor(engine: WasmEngine) {
    this.engine = engine;
  }

  /** Starts the app: puts the host and the spec where the bundle reads them and imports the bundle. */
  async start(bundle: string, specJson: string): Promise<void> {
    const host = this.engine.host();
    const onDispatch = host.onDispatch;

    host.onDispatch = (callback) => {
      onDispatch(() => {
        this.entries += 1;
        callback();
      });
    };


    Object.assign(globalThis, { __scx_host: host, scxLaunch: { spec: JSON.parse(specJson) } });
    await this.during(async () => {
      const directory = mkdtempSync(join(tmpdir(), "scx-input-"));

      try {
        const file = join(directory, `app-${Math.random().toString(36).slice(2)}.js`);

        await Bun.write(file, bundle);
        await import(file);
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }

      await this.pump();
    });
  }

  private async pump(): Promise<void> {
    for (let round = 0; round < 6; round += 1) await Promise.resolve();
    this.engine.apply();
    this.engine.layout();
  }

  /** Runs `body` with the virtual clock installed and the console caught, and restores both. */
  private async during(body: () => Promise<void>): Promise<void> {
    const restore = this.clock.install(globalThis);
    const saved: Swapped = { log: console.log, error: console.error, warn: console.warn };
    const { setTimeout: baseTimeout, setInterval: baseInterval } = globalThis;

    const entering = (callback: () => void) => (): void => {
      this.entries += 1;
      callback();
    };

    Object.assign(globalThis, {
      setTimeout: (callback: () => void, delay?: number) => Number(baseTimeout(entering(callback), delay)),
      setInterval: (callback: () => void, delay?: number) => Number(baseInterval(entering(callback), delay)),
    });
    const catchLevel = (level: string) => (...args: readonly string[]): void => split([{ level, text: args.map(String).join(" ") }], this.log, this.other);

    console.log = catchLevel("log");
    console.error = catchLevel("error");
    console.warn = catchLevel("warn");

    try {
      await body();
    } finally {
      console.log = saved.log;
      console.error = saved.error;
      console.warn = saved.warn;
      restore();
    }
  }

  /** The clock's timers count as entries too: each callback of a timer is wrapped as it is set. */
  async run(steps: readonly Step[]): Promise<void> {
    for (const step of steps) {
      await this.during(async () => {
        if (step.step === "frame") {
          await this.clock.frame(() => this.pump());

          return;
        }

        if (step.step === "call") {
          // SAFETY: the app puts scxDo on the global when it runs (tools/tear/app/input-app.tsx).
          const commands = (globalThis as { scxDo?: Record<string, (() => void) | undefined> }).scxDo;
          const found = commands?.[step.fn.replace(/^scxDo\./u, "")];

          this.entries += 1;

          try {
            found?.();
          } catch (failure) {
            this.callErrors += 1;
            this.reports.push(`step: ${failure instanceof Error ? failure.message : String(failure)}`);
          }

          await this.pump();

          return;
        }

        const report = await playScript({ engine: this.engine, clock: this.clock, now: () => this.clock.now(), settle: () => this.settle(), capture: undefined }, JSON.stringify([step]));

        if (!report.ok) this.reports.push(`step: ${report.error}`);
      });
    }
  }

  private async settle(): Promise<void> {
    for (let round = 0; round < 6; round += 1) await Promise.resolve();
  }

  async view(): Promise<View> {
    const jsDelta = this.entries;

    this.entries = 0;
    this.engine.apply();
    this.engine.layout();

    return { tree: this.engine.dump(), log: [...this.log], other: [...this.other], reports: [...this.reports], clock: this.clock.now(), jsDelta, errors: this.callErrors + this.engine.dispatchErrorCount() + this.clock.errors.length, nextTimer: this.clock.nextDue() ?? null };
  }

  async close(): Promise<void> {
    // The module is dropped with the session; there is nothing to close.
  }
}

/** The WebAssembly session: the module in this process, no GPU. */
export async function openWasmSession(bundle: string, specJson: string): Promise<Session> {
  const create = await sharedFactory();
  const site = SITE;
  const module = await create({ locateFile: (file: string) => join(site, file) });
  const engine = new WasmEngine(module);

  for (const [file, weight] of [
    ["Inter-Regular.ttf", 400],
    ["Inter-SemiBold.ttf", 600],
  ] as const) engine.addFont(await fontBytes(site, file), weight);
  engine.create(65_536, 262_144, 512, 0x121314ff, false, VIEWPORT.width, VIEWPORT.height);
  engine.setViewport(VIEWPORT.width, VIEWPORT.height, 1);
  const session = new Wasm(engine);

  await session.start(bundle, specJson);
  await session.view();

  return session;
}
