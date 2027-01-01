import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { host } from "@anomaly/tear/mbt";

import { BACKENDS, binary } from "../../e2e/js.ts";
import { buildScript } from "./bundle.ts";
import { sourcePlantOf } from "../plants/plants.ts";
import { ROOT } from "./root.ts";

import type { Backend } from "../../e2e/js.ts";
import type { AppLine, RunOptions } from "../app/services-app.ts";

/**
 * scx-services-model as a host of the model service-settles-once: one process per run, one line of JSON in and out per step.
 *
 * Ways it can fail, each with its own message: the program does not answer in time (it is killed), it ends early, or it ends with a
 * code other than 0. The end of a run has a second in which the service thread must end, as the app has.
 */

/** A line of a run: a step of one of the threads (engine/services/src/steps.h), what the program did, and what the app wrote. */
export type Line =
  | { readonly type: "step"; readonly at: string; readonly session: number; readonly id: number }
  | { readonly type: "began"; readonly name: string }
  | { readonly type: "reload"; readonly ok: boolean }
  | { readonly type: "wake" | "turn" | "closed" | "drained" | "end" }
  | { readonly type: "error" | "text"; readonly kind?: string; readonly stage?: string; readonly message?: string; readonly text?: string }
  | ({ readonly type: "app" } & AppLine);

export type Stats = { readonly thread: boolean; readonly calls: number; readonly late: number };

export type Seen = { readonly lines: readonly Line[]; readonly stats: Stats };

/** What the model sends: an operation of the program (engine/services/model/main.cc). A reload names what the new bundle does. */
export type Operation =
  | { readonly op: "js"; readonly fn: string; readonly inside: readonly number[] }
  | { readonly op: "service"; readonly steps: number }
  | { readonly op: "wait"; readonly ms: number }
  | { readonly op: "turn" | "close"; readonly inside: readonly number[] }
  | { readonly op: "reload"; readonly boot: number; readonly fails: boolean; readonly inside: readonly number[] }
  | { readonly op: "drain" };

type Result = { readonly type: string; readonly message?: string; readonly log: readonly (Line | { readonly type: "console"; readonly text: string })[]; readonly stats: Stats };

const PROGRAM = "scx-services-model";
const APP = join("tools", "tear", "app", "services-app.ts");
const LIMIT_MS = 60_000;

let bundle: Promise<string> | undefined;

function bundleText(): Promise<string> {
  bundle ??= buildScript(APP, Bun.env["SCX_PLANT_BUG"]);

  return bundle;
}

/** The program refuses a plant it does not know, and a TypeScript plant is in the bundle. */
function environment(): Record<string, string | undefined> {
  return sourcePlantOf(Bun.env["SCX_PLANT_BUG"]) === undefined ? { ...Bun.env } : { ...Bun.env, SCX_PLANT_BUG: "" };
}

function appLine(line: Result["log"][number]): Line {
  if (line.type !== "console") return line;

  // SAFETY: services-app.ts writes only such lines, and the program writes the others.
  return { type: "app", ...(JSON.parse(line.text) as AppLine) };
}

class ServiceRun {
  private readonly directory = mkdtempSync(join(tmpdir(), "scx-services-"));
  private readonly path = join(this.directory, "app.js");
  private readonly child: Bun.Subprocess<"pipe", "pipe", "pipe">;
  private readonly chunks: AsyncIterator<Uint8Array>;
  private readonly source: string;
  private buffered = "";
  private runs = 0;
  private readonly lines: Line[] = [];
  private stats: Stats = { thread: false, calls: 0, late: 0 };

  private constructor(backend: Backend, source: string) {
    this.source = source;
    this.write({ boot: 0, fails: false });
    this.child = Bun.spawn([binary(PROGRAM, backend), this.path], { stdin: "pipe", stdout: "pipe", stderr: "pipe", env: environment() });
    this.chunks = this.child.stdout[Symbol.asyncIterator]();
  }

  static async start(backend: Backend): Promise<ServiceRun> {
    const run = new ServiceRun(backend, await bundleText());

    await run.read();

    return run;
  }

  private write(options: Omit<RunOptions, "run">): void {
    this.runs += 1;
    writeFileSync(this.path, `globalThis.scxModelRun = ${JSON.stringify({ run: this.runs, ...options })};\n${this.source}`);
  }

  private async line(): Promise<string> {
    const decoder = new TextDecoder();

    for (;;) {
      const end = this.buffered.indexOf("\n");

      if (end >= 0) {
        const line = this.buffered.slice(0, end);

        this.buffered = this.buffered.slice(end + 1);

        return line;
      }

      const chunk = await this.chunks.next();

      if (chunk.done) throw new Error(`${PROGRAM} ended (${await this.child.exited}) during a step: ${await this.child.stderr.text()}`);
      this.buffered += decoder.decode(chunk.value, { stream: true });
    }
  }

  private async read(): Promise<void> {
    const timer = setTimeout(() => this.child.kill(), LIMIT_MS);

    try {
      // SAFETY: the program writes one such object per operation (print_result in main.cc).
      const result = JSON.parse(await this.line()) as Result;

      if (result.type !== "done") throw new Error(`${PROGRAM}: ${result.message ?? result.type}`);
      this.lines.push(...result.log.map(appLine));
      this.stats = result.stats;
    } finally {
      clearTimeout(timer);
    }
  }

  async send(operation: Operation): Promise<void> {
    if (operation.op === "reload") this.write(operation);
    this.child.stdin.write(`${JSON.stringify(operation)}\n`);
    await this.child.stdin.flush();
    await this.read();
  }

  seen(): Seen {
    return { lines: [...this.lines], stats: this.stats };
  }

  async close(): Promise<void> {
    const timer = setTimeout(() => this.child.kill(), LIMIT_MS);

    try {
      await this.child.stdin.end();
      const code = await this.child.exited;

      if (code !== 0) throw new Error(`${PROGRAM} ended with code ${code}: ${await this.child.stderr.text()}`);
    } finally {
      clearTimeout(timer);
      rmSync(this.directory, { recursive: true, force: true });
    }
  }
}

function serviceHost(backend: Backend) {
  return host<{ readonly run: ServiceRun }, Operation, null, Seen>({
    open: async () => {
      process.chdir(ROOT);

      return { run: await ServiceRun.start(backend) };
    },
    act: async (app, operation) => {
      process.chdir(ROOT);
      await app.run.send(operation);

      return null;
    },
    observe: (app) => app.run.seen(),
    close: (app) => app.run.close(),
  });
}

const BUILT = BACKENDS.filter((backend) => existsSync(join(ROOT, binary(PROGRAM, backend))));

if (BUILT.length === 0) throw new Error(`${PROGRAM} is not built (run \`bun run build\`; release presets have none)`);

export const SERVICE_HOSTS = Object.fromEntries(BUILT.map((backend) => [`native-${backend.name}`, serviceHost(backend)] as const));

export const SERVICE_SIDES: readonly string[] = Object.keys(SERVICE_HOSTS);
