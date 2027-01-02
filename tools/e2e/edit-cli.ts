/**
 * Runs scx-edit-cli (engine/edit-cli/README.md) for the tests of the edit model: one process that stays, one line of JSON in and out for
 * each operation. Set SCX_TEXT_TARGET=wasm to run the cases of edit.test.ts on the WebAssembly build.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";

import { binary } from "./js.ts";

export type Target = "native" | "wasm";

export type Limits = {
  readonly max_bytes?: number;
  readonly max_utf16?: number;
  readonly multiline?: boolean;
  readonly read_only?: boolean;
};

/** Start, end, and 1 for the part being converted. */
export type Clause = readonly number[];

/** What of the field's own text an operation passes back to it, as a view. */
export type Own = "text" | "selected" | "composition";

/** Offsets are bytes. `hex` is for text that JSON cannot carry. */
export type Operation =
  | ({ readonly op: "open"; readonly seq?: number; readonly quiet?: boolean } & Limits)
  | ({ readonly op: "limits" } & Limits)
  | { readonly op: "view"; readonly columns?: number; readonly rtl?: boolean }
  | { readonly op: "insert"; readonly text?: string; readonly hex?: string; readonly times?: number; readonly from?: Own; readonly pasted?: boolean }
  | { readonly op: "run"; readonly command: string; readonly wild?: number; readonly upstream?: boolean }
  | {
      readonly op: "ime";
      readonly kind: "preedit" | "commit" | "cancel";
      readonly text?: string;
      readonly hex?: string;
      readonly times?: number;
      readonly start?: number;
      readonly end?: number;
      readonly clauses?: readonly Clause[];
      readonly before?: number;
      readonly after?: number;
    }
  | { readonly op: "select"; readonly anchor: number; readonly focus: number; readonly upstream?: boolean }
  | { readonly op: "value"; readonly text?: string; readonly hex?: string; readonly times?: number; readonly from?: Own; readonly seq?: number }
  | { readonly op: "focus"; readonly on: boolean }
  | { readonly op: "finish" }
  | { readonly op: "cancel" };

export type Composition = { readonly text: string; readonly at: number; readonly start: number; readonly end: number; readonly clauses: readonly Clause[] };

export type Seen = {
  readonly bytes: number;
  readonly utf16: number;
  readonly anchor: number;
  readonly focus: number;
  readonly upstream: boolean;
  readonly seq: number;
  readonly steps: number;
  /** Bytes of undo history. */
  readonly history: number;
  /** Text, selection, composition. */
  readonly changed: readonly [boolean, boolean, boolean];
  readonly text: string;
  readonly selected: string;
  readonly composition: Composition | null;
};

export type Keys = { readonly key_ns: number; readonly scan_ns: number; readonly allocations: number; readonly bytes: number; readonly steps: number };

const PROGRAM = "scx-edit-cli";
const WASM_MODULE = join("build", "wasm-release", "bin", `${PROGRAM}.js`);
const LIMIT_MS = 60_000;

export const TARGET: Target = Bun.env["SCX_TEXT_TARGET"] === "wasm" ? "wasm" : "native";

const fileOf = (target: Target): string => (target === "wasm" ? WASM_MODULE : binary(PROGRAM));

export function isBuilt(target: Target): boolean {
  return existsSync(fileOf(target));
}

/** Only the native debug builds have planted bugs, and the other one refuses to run with one named. */
export function startProgram(target: Target, args: readonly string[] = ["--drive"]): Bun.Subprocess<"pipe", "pipe", "pipe"> {
  const command = target === "wasm" ? [process.execPath, fileOf(target), ...args] : [fileOf(target), ...args];
  const env = target === "wasm" ? { ...Bun.env, SCX_PLANT_BUG: "" } : { ...Bun.env };

  return Bun.spawn(command, { env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
}

export class EditProgram {
  private readonly child: Bun.Subprocess<"pipe", "pipe", "pipe">;
  private readonly chunks: AsyncIterator<Uint8Array>;
  private readonly decoder = new TextDecoder("utf-8", { fatal: true });
  private buffered = "";

  constructor(target: Target) {
    this.child = startProgram(target);
    this.chunks = this.child.stdout[Symbol.asyncIterator]();
    // It ends with its input, so it never keeps the test process alive.
    this.child.unref();
  }

  private async line(): Promise<string> {
    for (;;) {
      const end = this.buffered.indexOf("\n");

      if (end >= 0) {
        const line = this.buffered.slice(0, end);

        this.buffered = this.buffered.slice(end + 1);

        return line;
      }

      const chunk = await this.chunks.next();

      if (chunk.done) throw new Error(`${PROGRAM} ended (${await this.child.exited}): ${await this.child.stderr.text()}`);
      this.buffered += this.decoder.decode(chunk.value, { stream: true });
    }
  }

  /** One answer, as JSON, for each operation. */
  async raw(operations: readonly object[]): Promise<unknown[]> {
    const timer = setTimeout(() => this.child.kill(), LIMIT_MS);
    const answers: unknown[] = [];

    try {
      for (const operation of operations) {
        this.child.stdin.write(`${JSON.stringify(operation)}\n`);
        await this.child.stdin.flush();
        answers.push(JSON.parse(await this.line()));
      }
    } finally {
      clearTimeout(timer);
    }

    return answers;
  }

  async run(operations: readonly Operation[]): Promise<Seen[]> {
    // SAFETY: the program answers each of these with its state (engine/edit-cli/driver.cc).
    return (await this.raw(operations)) as Seen[];
  }

  /** Types `text` `times` times, one call each. */
  async keys(text: string, times: number): Promise<Keys> {
    // SAFETY: the program answers `keys` with these numbers (engine/edit-cli/driver.cc).
    return (await this.raw([{ op: "keys", text, times }]))[0] as Keys;
  }

  /** The bytes that the preedit holds, which can be more than its length. */
  async preeditMemory(): Promise<number> {
    // SAFETY: the program answers `memory` with this number (engine/edit-cli/driver.cc).
    return ((await this.raw([{ op: "memory" }]))[0] as { readonly preedit: number }).preedit;
  }

  /** The command of a key, or null when the key is the app's. */
  async binding(key: number, mods: number, platform: "mac" | "windows", multiline: boolean): Promise<string | null> {
    // SAFETY: the program answers `binding` with one command or null (engine/edit-cli/driver.cc).
    const answer = (await this.raw([{ op: "binding", key, mods, platform, multiline }]))[0] as { readonly command: string | null };

    return answer.command;
  }

  async close(): Promise<number> {
    await this.child.stdin.end();

    return this.child.exited;
  }
}
