import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { binary } from "../../e2e/js.ts";
import { pidAlive } from "../../e2e/dev-harness.ts";
import { cppSpec, resolveSpec } from "../gen/edits.ts";
import { sourcePlantOf } from "../plants/plants.ts";
import { VIEWPORT } from "./wasm.ts";

import type { Backend } from "../../e2e/js.ts";
import type { AppSpec } from "../gen/spec.ts";

/**
 * A generated app on the native host, one `scx-app --drive` child per case (headless, no GPU): the spec goes in front of the gen-app
 * bundle as one JSON string literal (`scxLaunch`), and every step is one line on the child's stdin and one reply line on its stdout
 * (engine/scx/README.md, --drive). The child is ended when the host closes, at the step limit, and on an exception; strays are
 * listed and killed by process id as tools/e2e/dev-harness.ts does.
 *
 * Ways it can fail, each with its own message: the binary is not built (names the preset and `bun run build`); a step takes longer
 * than the limit (the child is killed and the error names the engine and the step); the child ends early or prints a line that is not JSON.
 */

const STEP_LIMIT_MS = 30_000;
const CLOSE_LIMIT_MS = 5000;

const children = new Set<number>();

/** One console line of the app. */
export type ConsoleLine = { readonly level: string; readonly text: string };

/** What a state step replies with (engine/scx/src/drive.cc). */
export type State = {
  readonly type: "state";
  readonly treeHash: string;
  readonly nodes: number;
  readonly timers: number;
  readonly listeners: number;
  readonly clock: number;
  readonly nextTimer: number | null;
  readonly errors: number;
  readonly pendingBatch: boolean;
  /** The tree's invariant check in a debug build: empty when it holds; null in a release build, which does not run it. */
  readonly invariants: string | null;
  /** C++ apps: the size of the reconciler's handler table; null for a JS app. */
  readonly handlers: number | null;
  /** JS apps: how many times the engine entered JS (a timer, a dispatch, a pump); null for a C++ app. */
  readonly jsEntries: number | null;
};

/** What texts have cost since the start: the `text-work` step (engine/scx/README.md). */
export type TextWork = { readonly passes: number; readonly measures: number; readonly read: number; readonly misses: number; readonly hits: number; readonly evictions: number; readonly atlasResets: number };

/** What a `snap` step replies with: the hash of the pixels read back, and which path drew them. */
export type Snap = {
  readonly type: "snap";
  readonly sha256: string;
  readonly size: readonly [number, number];
  readonly damage: "whole" | "incremental" | "full";
  readonly batch: "none" | "rebuilt" | "patched" | "reused";
  readonly kept: boolean;
};

export type Hit = { readonly type: "hit"; readonly x: number; readonly y: number; readonly key: string | null; readonly id: number | null };

/** A line to send: a step of the script format, or the `state` step. */
export type DriveStep = {
  readonly step: string;
  readonly path?: string;
  readonly action?: string;
  readonly key?: string;
  readonly ms?: number;
  readonly fn?: string;
  readonly cold?: boolean;
  readonly cull?: boolean;
  readonly png?: string;
  readonly raw?: string;
  /** Where the snap writes the scene file of the frame it drew (tools/ref/README.md). */
  readonly scene?: string;
  readonly x?: number;
  readonly y?: number;
  readonly burst?: number;
};

/** A reply line: what every reply has, and the fields of a `state` reply. */
export type Reply = Partial<Omit<State, "type">> & Partial<TextWork> & { readonly type: string; readonly message?: string; readonly ok?: boolean; readonly status?: string; readonly bundleBytes?: number; /** A reload reply: what the frame renderer keeps: none (no frame yet), current (the app's document), detached (after a reload, until the next frame) or stale (another document: a reload left it behind). */ readonly paint?: string; readonly text?: string; readonly level?: string };

export type NativeHost = {
  readonly backend: Backend;
  /** The tree dump after layout, ids included. */
  tree(): Promise<string>;
  state(): Promise<State>;
  /** Draws the frame as a capture and reads it back: the hash, and which path drew it. `raw` keeps the pixels in a file. */
  snap(options?: { readonly cold?: boolean; readonly cull?: boolean; readonly png?: string; readonly raw?: string; readonly scene?: string | undefined }): Promise<Snap>;
  hit(x: number, y: number): Promise<Hit>;
  /** Where the host keeps its files for the case. */
  readonly directory: string;
  /** Sends one script step (a line of a script file) and returns the reply. */
  step(line: DriveStep): Promise<Reply>;
  /** Like step, but an `error` reply is returned (a handler that threw is one), not thrown. */
  attempt(line: DriveStep): Promise<Reply>;
  /** The console lines the app wrote since the last call. */
  takeConsole(): ConsoleLine[];
  /** The records the event buffer counted as dropped since the last take (a child started with `trace`). */
  takeDropped(): number;
  /** What the child wrote to stderr besides console lines; all of it once close() has resolved. */
  stderrText(): string;
  close(): Promise<void>;
};

export function nativeBinary(backend: Backend): string {
  return binary("scx-app", backend);
}

/** The reason the native host cannot run here, or undefined. */
export function nativeMissing(backend: Backend): string | undefined {
  const path = nativeBinary(backend);

  return existsSync(path) ? undefined : `${path} is not built (preset ${backend.preset}; run \`bun run build\` or set SCX_PRESET)`;
}

/** Ends every child a case left behind; returns their process ids. */
export function killStrays(): number[] {
  const stray = [...children].filter((pid) => pidAlive(pid));

  for (const pid of stray) {
    try {
      process.kill(pid);
    } catch {
      // It ended between the check and the kill.
    }
  }

  children.clear();

  return stray;
}

/** The child's environment: a TypeScript plant is in the bundle, and scx-app refuses a plant name it does not know, so it is left out. */
function childEnvironment(extra: Readonly<Record<string, string>>) {
  const environment = { ...Bun.env, ...extra };

  if (sourcePlantOf(environment["SCX_PLANT_BUG"]) !== undefined) delete environment["SCX_PLANT_BUG"];

  return environment;
}

/** The script a child runs: the spec (and the name of the app, when it has one) in front of the bundle. */
export function launchScript(specJson: string, bundle: string, app?: string): string {
  return `globalThis.scxLaunch = { spec: JSON.parse(${JSON.stringify(specJson)})${app === undefined ? "" : `, app: ${JSON.stringify(app)}`} };\n${bundle}`;
}

/** How a child is started: the size of the viewport, the scale, and extra environment (the checking modes of the pixel rules). */
export type Options = { readonly size?: { readonly width: number; readonly height: number }; readonly scale?: number; readonly opWords?: number; readonly env?: Readonly<Record<string, string>>; /** The name the app logs under (`scxLaunch.app`). */ readonly app?: string; /** --dev: the child watches its bundle file and a `reload-check` step reloads it. */ readonly dev?: boolean; /** --trace, which takeDropped() reads. */ readonly trace?: boolean; /** More flags for the child. */ readonly args?: readonly string[] };

const TRACE = "trace.jsonl";

class Child implements NativeHost {
  readonly backend: Backend;
  readonly directory: string;
  private readonly process: Bun.Subprocess<"pipe", "pipe", "pipe">;
  private readonly chunks: AsyncIterator<Uint8Array>;
  private readonly decoder = new TextDecoder();
  private buffered = "";
  private stderr = "";
  private readonly drained: Promise<void>;
  /** The lines the app wrote with console.log since they were last taken (the drive loop prints them as `console` replies). */
  private readonly console: ConsoleLine[] = [];
  private steps = 0;
  private dropped = 0;

  constructor(backend: Backend, directory: string, args: readonly string[], env: Readonly<Record<string, string>>) {
    this.backend = backend;
    this.directory = directory;

    const child = Bun.spawn([...args], { stdin: "pipe", stdout: "pipe", stderr: "pipe", env: childEnvironment(env) });

    this.process = child;
    children.add(child.pid);
    this.chunks = child.stdout[Symbol.asyncIterator]();
    // The app's console.log goes to stderr as {"type":"console",...} lines (engine/scx/src/js_app.cc); the rest is kept for messages.
    this.drained = (async () => {
      let pending = "";

      for await (const chunk of child.stderr) {
        pending += this.decoder.decode(chunk, { stream: true });

        for (let end = pending.indexOf("\n"); end >= 0; end = pending.indexOf("\n")) {
          const line = pending.slice(0, end);

          pending = pending.slice(end + 1);

          if (line.startsWith('{"type":"console"')) {
            // SAFETY: console_json (engine/js-host/src/session.cc) writes exactly these fields.
            const parsed = JSON.parse(line) as ConsoleLine;

            this.console.push({ level: parsed.level, text: parsed.text });
          } else this.stderr += `${line}\n`;
        }
      }
    })();
  }

  private async readLine(): Promise<string> {
    for (;;) {
      const end = this.buffered.indexOf("\n");

      if (end >= 0) {
        const line = this.buffered.slice(0, end);

        this.buffered = this.buffered.slice(end + 1);

        return line;
      }

      const chunk = await this.chunks.next();

      if (chunk.done) throw new Error(`scx-app (${this.backend.name}) ended (code ${this.process.exitCode}) while a step was waiting: ${this.stderr.slice(0, 2000)}`);
      this.buffered += this.decoder.decode(chunk.value, { stream: true });
    }
  }

  private async reply(): Promise<Reply> {
    for (;;) {
      const line = await this.readLine();

      if (!line.startsWith("{")) continue;
      // SAFETY: --drive prints one JSON object per line (engine/scx/src/drive.cc, the script machine's step lines).
      const parsed = JSON.parse(line) as Reply;

      if (["step", "state", "error", "snap", "hit", "reload", "text-work"].includes(parsed.type)) return parsed;


    }
  }

  private async send(line: DriveStep, tolerant = false): Promise<Reply> {
    this.steps += 1;
    const at = `step ${this.steps} ${JSON.stringify(line).slice(0, 120)}`;

    let timer: ReturnType<typeof setTimeout> | undefined;

    const limit = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        this.process.kill();
        reject(new Error(`scx-app --drive (${this.backend.name}) did not answer ${at} in ${STEP_LIMIT_MS} ms; the child was killed`));
      }, STEP_LIMIT_MS);
    });

    try {
      this.process.stdin.write(`${JSON.stringify(line)}\n`);
      void this.process.stdin.flush();
      const reply = await Promise.race([this.reply(), limit]);

      if (reply.type === "error" && !tolerant) throw new Error(`scx-app --drive (${this.backend.name}) refused ${at}: ${reply.message ?? ""}`);

      return reply;
    } finally {
      clearTimeout(timer);
    }
  }

  async tree(): Promise<string> {
    const path = join(this.directory, `tree-${this.steps}.json`);

    await this.send({ step: "tree", path });

    return readFileSync(path, "utf8");
  }

  async state(): Promise<State> {
    // SAFETY: the state reply has every field of State (engine/scx/src/drive.cc, `state`).
    return (await this.send({ step: "state" })) as State;
  }

  async snap(options: { readonly cold?: boolean; readonly cull?: boolean; readonly png?: string; readonly raw?: string; readonly scene?: string | undefined } = {}): Promise<Snap> {
    // SAFETY: the snap reply has every field of Snap (engine/scx/src/drive.cc, `snap`).
    return (await this.send({ step: "snap", ...options })) as Snap;
  }

  async hit(x: number, y: number): Promise<Hit> {
    // SAFETY: the hit reply has every field of Hit (engine/scx/src/drive.cc, `hit`).
    return (await this.send({ step: "hit", x, y })) as Hit;
  }

  step(line: DriveStep): Promise<Reply> {
    return this.send(line);
  }

  attempt(line: DriveStep): Promise<Reply> {
    return this.send(line, true);
  }

  stderrText(): string {
    return this.stderr;
  }

  takeConsole(): ConsoleLine[] {
    return this.console.splice(0);
  }

  takeDropped(): number {
    const path = join(this.directory, TRACE);

    if (!existsSync(path)) return 0;
    let total = 0;

    for (const line of readFileSync(path, "utf8").split("\n")) {
      if (!line.startsWith('{"type":"dispatch"')) continue;
      // SAFETY: the driver writes a dispatch line with these fields (engine/scx/src/js_driver.cc).
      total += (JSON.parse(line) as { readonly dropped: number }).dropped;
    }

    const since = total - this.dropped;

    this.dropped = total;

    return since;
  }

  async close(): Promise<void> {
    const { pid } = this.process;

    try {
      void this.process.stdin.end();
      const ended = await Promise.race([this.process.exited, Bun.sleep(CLOSE_LIMIT_MS).then(() => undefined)]);

      if (ended === undefined) {
        this.process.kill();
        await this.process.exited;
      }

      await this.drained;
    } finally {
      children.delete(pid);
      rmSync(this.directory, { recursive: true, force: true });
    }
  }
}

/** Starts the child with the spec and the bundle; it has run the app when this resolves (the first step is a state). Edits wait for runEdit(). */
export function openNative(backend: Backend, bundle: string, spec: AppSpec, options: Options = {}): Promise<NativeHost> {
  return openNativeJson(backend, bundle, JSON.stringify(resolveSpec(spec).resolved), options);
}

/** The command line of a child that runs a script file and takes steps. */
function driveArguments(backend: Backend, script: string, directory: string, options: Options): string[] {
  const { width, height } = options.size ?? VIEWPORT;
  const { args = [], scale = 1, opWords = 65_536 } = options;
  const dev = options.dev === true ? ["--dev"] : [];
  const trace = options.trace === true ? ["--trace", join(directory, TRACE)] : [];

  return [nativeBinary(backend), ...args, "--drive", "--bundle", script, "--size", `${width}x${height}`, "--scale", String(scale), "--op-words", String(opWords), ...dev, ...trace];
}

/** The same for an app that reads its own spec (the input and timer models): `specJson` is the JSON of what `scxLaunch.spec` holds. */
export async function openNativeJson(backend: Backend, bundle: string, specJson: string, options: Options = {}): Promise<NativeHost> {
  const missing = nativeMissing(backend);

  if (missing !== undefined) throw new Error(missing);
  const directory = mkdtempSync(join(tmpdir(), "scx-drive-"));
  const script = join(directory, "app.js");

  writeFileSync(script, launchScript(specJson, bundle, options.app));
  const host = new Child(backend, directory, driveArguments(backend, script, directory, options), options.env ?? {});

  try {
    await host.state();
  } catch (thrown) {
    await host.close();
    throw thrown;
  }

  return host;
}

export function genBinary(backend: Backend): string {
  return binary("scx-gen", backend);
}

/** The C++ app of the spec (scx-gen): the same tree, built with the builder, Cx and the Reconciler. Edits wait for runGenEdits(). */
export async function openGen(backend: Backend, spec: AppSpec, options: Options = {}): Promise<NativeHost> {
  const path = genBinary(backend);

  if (!existsSync(path)) throw new Error(`${path} is not built (preset ${backend.preset}; run \`bun run build\`)`);
  const directory = mkdtempSync(join(tmpdir(), "scx-gen-"));
  const file = join(directory, "spec.json");
  const size = options.size ?? VIEWPORT;

  writeFileSync(file, JSON.stringify(cppSpec(spec)));
  const args = [path, "--drive", "--size", `${size.width}x${size.height}`, "--scale", String(options.scale ?? 1), "--op-words", String(options.opWords ?? 65_536)];
  const host = new Child(backend, directory, args, { ...options.env, SCX_GEN_SPEC: file });

  try {
    await host.state();
  } catch (thrown) {
    await host.close();
    throw thrown;
  }

  return host;
}

/** Runs the next edit of the app: the call of its `scxNextEdit`. */
export function nextEdit(host: NativeHost): Promise<Reply> {
  return host.step({ step: "call", fn: "scxNextEdit" });
}

/** Runs the next edit on scx-gen: one millisecond of its clock. */
export function nextGenEdit(host: NativeHost): Promise<Reply> {
  return host.step({ step: "wait", ms: 1 });
}

/** Runs every edit of the spec on scx-gen: one millisecond of its clock each, the timer of the next tree. */
export async function runGenEdits(host: NativeHost, spec: AppSpec): Promise<void> {
  for (const _edit of resolveSpec(spec).resolved.edits) await host.step({ step: "wait", ms: 1 });
}

/** Runs every edit of the spec, one call each. */
export async function runEdits(host: NativeHost, spec: AppSpec): Promise<void> {
  for (const _edit of resolveSpec(spec).resolved.edits) await host.step({ step: "call", fn: "scxNextEdit" });
}
