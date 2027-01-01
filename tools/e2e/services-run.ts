import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { buildApp } from "../../packages/solid/bundle.ts";
import { until } from "./dev-harness.ts";
import { binary } from "./js.ts";

import type { Backend } from "./js.ts";

/** Runs the fixtures of the service bridge (fixtures/services) in a window and reads the lines they report. */

const FIXTURES = join("tools", "e2e", "fixtures", "services");

const built = new Map<string, Promise<string>>();

/** The fixture as an app script that knows its folder. Each is bundled once. */
export async function serviceScript(name: string, folder: string): Promise<string> {
  const script = built.get(name) ?? buildApp(join(FIXTURES, `${name}.tsx`)).then((app) => app.script.text());

  built.set(name, script);

  return `globalThis.scxTestFolder = ${JSON.stringify(resolve(folder).replaceAll("\\", "/"))};\n${await script}`;
}

/** What `name=JSON` lines say. */
type Reported = { readonly name: string; readonly text: string };

export function consoleLines(stderr: string): string[] {
  return stderr
    .split(/\r?\n/u)
    .filter((line) => line.startsWith('{"type":"console"'))
    .map((line) => {
      // SAFETY: the engine writes this line (js_host::console_json), and the test services write the same shape.
      const { text } = JSON.parse(line) as { readonly text: string };

      return text;
    });
}

function reports(stderr: string): Reported[] {
  return consoleLines(stderr).flatMap((line) => {
    const [, name, text] = /^([a-zA-Z-]+)=(.*)$/su.exec(line) ?? [];

    return name === undefined || text === undefined ? [] : [{ name, text }];
  });
}

export function errorLines(stderr: string): string[] {
  return stderr.split(/\r?\n/u).filter((line) => line.startsWith('{"type":"error"'));
}

export type LabOptions = {
  readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  /** Keeps two runs of one fixture apart. */
  readonly label?: string;
  /** Another program than scx-services-lab. */
  readonly program?: string;
  /** Script text that runs before the fixture. */
  readonly before?: string;
};

/** One run of a fixture in scx-services-lab. Its output and trace stay in its folder, as the artifact. */
export class LabRun {
  readonly folder: string;
  readonly title: string;
  out = "";
  err = "";
  private closeAskedAt: number | undefined;
  private endedAt: number | undefined;
  private readonly child: Bun.Subprocess<"ignore", "pipe", "pipe">;
  private readonly finished: Promise<number>;

  private constructor(folder: string, title: string, child: Bun.Subprocess<"ignore", "pipe", "pipe">) {
    this.folder = folder;
    this.title = title;
    this.child = child;
    this.finished = this.listen();
  }

  static async start(root: string, backend: Backend, name: string, options: LabOptions = {}): Promise<LabRun> {
    const label = options.label ?? name;
    const folder = join(root, backend.name, label);
    const title = `scx services ${backend.name} ${label}`;
    const bundle = join(folder, "app.js");

    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true });
    writeFileSync(bundle, (options.before ?? "") + (await serviceScript(name, folder)));
    const command = [binary(options.program ?? "scx-services-lab", backend), "--bundle", bundle, "--title", title, "--trace", join(folder, "trace.jsonl"), ...(options.args ?? [])];

    return new LabRun(folder, title, Bun.spawn(command, { stdout: "pipe", stderr: "pipe", env: { ...process.env, SCX_DAMAGE_CHECK: "0", ...options.env } }));
  }

  private async listen(): Promise<number> {
    const read = async (stream: ReadableStream<Uint8Array>, add: (text: string) => void): Promise<void> => {
      const decoder = new TextDecoder();

      for await (const chunk of stream) add(decoder.decode(chunk, { stream: true }));
    };

    const [code] = await Promise.all([
      this.child.exited.then((exited) => {
        this.endedAt = performance.now();

        return exited;
      }),
      read(this.child.stdout, (text) => {
        this.out += text;

        // --exit-after-ms prints this line and then closes the window.
        if (this.out.includes('{"type":"stats"')) this.closeAsked();
      }),
      read(this.child.stderr, (text) => {
        this.err += text;
      }),
    ]);

    writeFileSync(join(this.folder, "stdout.log"), this.out);
    writeFileSync(join(this.folder, "stderr.log"), this.err);

    return code;
  }

  get pid(): number {
    return this.child.pid;
  }

  /** The window is being closed from now on. Only the first time counts. */
  closeAsked(): void {
    this.closeAskedAt ??= performance.now();
  }

  /** How long the process lived after its window was told to close. */
  closingMs(): number {
    if (this.closeAskedAt === undefined || this.endedAt === undefined) throw new Error(`${this.title}: nobody saw it close and end`);

    return this.endedAt - this.closeAskedAt;
  }

  /** What the fixture last reported under that name. */
  reported(name: string): string | undefined {
    // A long line arrives in parts, and the last one may not be whole yet.
    return reports(this.err.slice(0, this.err.lastIndexOf("\n") + 1)).findLast((entry) => entry.name === name)?.text;
  }

  /** Waits for the report. A process that ended without it fails at once, with what it wrote. */
  async until(name: string, limitMs = 30_000): Promise<string> {
    return until(
      `${name} from ${this.title}`,
      () => {
        const text = this.reported(name);

        if (text === undefined && this.child.exitCode !== null) throw new Error(`${this.title} ended (${this.child.exitCode}) without reporting ${name}:\n${this.err}`);

        return text;
      },
      limitMs,
    );
  }

  /** Tells a waitFile call of the fixture to go on. */
  release(name: string): void {
    writeFileSync(join(this.folder, name), "");
  }

  /** The exit code. A sanitizer's report fails the test also where the test ends the process, or the engine ends without the sanitizer's own code. */
  private async exitCode(): Promise<number> {
    const code = await this.finished;

    if (/(?:Address|Thread|UndefinedBehavior)Sanitizer|runtime error:/u.test(this.err)) throw new Error(`${this.title} has a sanitizer report:\n${this.err}`);

    return code;
  }

  /** Waits for the process to end by itself; ends it after the limit, and then the code is -1. */
  async ended(limitMs = 30_000): Promise<number> {
    let killed = false;

    const timer = setTimeout(() => {
      killed = true;
      this.child.kill();
    }, limitMs);

    try {
      const code = await this.exitCode();

      return killed ? -1 : code;
    } finally {
      clearTimeout(timer);
    }
  }

  async stop(): Promise<void> {
    this.child.kill();
    await this.exitCode();
  }
}
