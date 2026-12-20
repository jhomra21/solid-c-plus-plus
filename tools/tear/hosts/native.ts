import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { binary } from "../../e2e/js.ts";
import { pidAlive } from "../../e2e/dev-harness.ts";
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
 * than the limit (the child is killed and the error names the step); the child ends early or prints a line that is not JSON.
 */

const STEP_LIMIT_MS = 10_000;
const CLOSE_LIMIT_MS = 5000;

const children = new Set<number>();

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
};

/** A line to send: a step of the script format, or the `state` step. */
export type DriveStep = { readonly step: string; readonly path?: string; readonly action?: string; readonly key?: string; readonly ms?: number };

/** A reply line: what every reply has, and the fields of a `state` reply. */
export type Reply = Partial<Omit<State, "type">> & { readonly type: string; readonly message?: string; readonly ok?: boolean };

export type NativeHost = {
  readonly backend: Backend;
  /** The tree dump after layout, ids included. */
  tree(): Promise<string>;
  state(): Promise<State>;
  /** Sends one script step (a line of a script file) and returns the reply. */
  step(line: DriveStep): Promise<Reply>;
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
function childEnvironment() {
  const environment = { ...Bun.env };

  if (sourcePlantOf(environment["SCX_PLANT_BUG"]) !== undefined) delete environment["SCX_PLANT_BUG"];

  return environment;
}

function launchScript(spec: AppSpec, bundle: string): string {
  return `globalThis.scxLaunch = { spec: JSON.parse(${JSON.stringify(JSON.stringify(spec))}) };\n${bundle}`;
}

class Child implements NativeHost {
  readonly backend: Backend;
  private readonly process: Bun.Subprocess<"pipe", "pipe", "pipe">;
  private readonly directory: string;
  private readonly chunks: AsyncIterator<Uint8Array>;
  private readonly decoder = new TextDecoder();
  private buffered = "";
  private stderr = "";
  private steps = 0;

  constructor(backend: Backend, directory: string, script: string) {
    this.backend = backend;
    this.directory = directory;
    const args = [nativeBinary(backend), "--drive", "--bundle", script, "--size", `${VIEWPORT.width}x${VIEWPORT.height}`, "--scale", "1", "--op-words", "65536"];

    const child = Bun.spawn(args, { stdin: "pipe", stdout: "pipe", stderr: "pipe", env: childEnvironment() });

    this.process = child;
    children.add(child.pid);
    this.chunks = child.stdout[Symbol.asyncIterator]();
    void (async () => {
      for await (const chunk of child.stderr) this.stderr += this.decoder.decode(chunk, { stream: true });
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

      if (chunk.done) throw new Error(`scx-app ended (code ${this.process.exitCode}) while a step was waiting: ${this.stderr.slice(0, 2000)}`);
      this.buffered += this.decoder.decode(chunk.value, { stream: true });
    }
  }

  private async reply(): Promise<Reply> {
    for (;;) {
      const line = await this.readLine();

      if (!line.startsWith("{")) continue;
      // SAFETY: --drive prints one JSON object per line (engine/scx/src/drive.cc, the script machine's step lines).
      const parsed = JSON.parse(line) as Reply;

      if (parsed.type === "step" || parsed.type === "state" || parsed.type === "error") return parsed;
    }
  }

  private async send(line: DriveStep): Promise<Reply> {
    this.steps += 1;
    const at = `step ${this.steps} ${JSON.stringify(line).slice(0, 120)}`;

    let timer: ReturnType<typeof setTimeout> | undefined;

    const limit = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        this.process.kill();
        reject(new Error(`scx-app --drive did not answer ${at} in ${STEP_LIMIT_MS} ms; the child was killed`));
      }, STEP_LIMIT_MS);
    });

    try {
      this.process.stdin.write(`${JSON.stringify(line)}\n`);
      void this.process.stdin.flush();
      const reply = await Promise.race([this.reply(), limit]);

      if (reply.type === "error") throw new Error(`scx-app --drive refused ${at}: ${reply.message ?? ""}`);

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

  step(line: DriveStep): Promise<Reply> {
    return this.send(line);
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
    } finally {
      children.delete(pid);
      rmSync(this.directory, { recursive: true, force: true });
    }
  }
}

/** Starts the child with the spec and the bundle; it has run the app when this resolves (the first step is a state). */
export async function openNative(backend: Backend, bundle: string, spec: AppSpec): Promise<NativeHost> {
  const missing = nativeMissing(backend);

  if (missing !== undefined) throw new Error(missing);
  const directory = mkdtempSync(join(tmpdir(), "scx-drive-"));
  const script = join(directory, "app.js");

  writeFileSync(script, launchScript(spec, bundle));
  const host = new Child(backend, directory, script);

  try {
    await host.state();
  } catch (thrown) {
    await host.close();
    throw thrown;
  }

  return host;
}
