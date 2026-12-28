import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { flatten, runExecutable, withoutIds } from "./examples.ts";

import type { Dump, Run } from "./examples.ts";

/** Helpers for the scripted-input tests: write a script, run an example with it, read the trace. */

export type TraceLine = {
  readonly type: string;
  readonly status?: string;
  readonly reason?: string;
  readonly kind?: string;
  readonly t?: number;
  readonly ops?: Readonly<Record<string, number>>;
  readonly dropped?: number;
  readonly handled?: boolean;
  readonly drawn?: boolean;
  readonly records?: number;
  readonly key?: string | null;
  readonly error?: string;
  readonly scale?: number;
  readonly x?: number;
  readonly y?: number;
};

export function writeFile(path: string, content: string): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);

  return path;
}

const TAP_FIXTURE = join("tools", "e2e", "fixtures", "hello-script", "tap.json");

/**
 * A copy of the hello tap script that writes its dumps and pictures into `directory`. The fixture names
 * artifacts/e2e/hello-script, which hello-script.test.ts empties, so a file that runs beside it needs its own copy.
 */
export function tapScriptInto(directory: string): string {
  const script = readFileSync(TAP_FIXTURE, "utf8").replaceAll("artifacts/e2e/hello-script", directory.replaceAll("\\", "/"));

  return writeFile(join(directory, "tap.script.json"), script);
}

export type Scripted = {
  readonly run: Run;
  readonly trace: readonly TraceLine[];
  readonly tree: string;
};

/** Runs `executable` with a script made of `steps`, then returns its output, trace and final tree. */
export async function scripted(directory: string, name: string, executable: string, scene: string, steps: readonly object[], extra: readonly string[] = []): Promise<Scripted> {
  const script = writeFile(join(directory, `${name}.script.json`), JSON.stringify(steps, null, 2));
  const tracePath = join(directory, `${name}.trace.jsonl`);
  const treePath = join(directory, `${name}.tree.json`);
  const run = await runExecutable(executable, ["--scene", scene, "--script", script, "--trace", tracePath, "--tree", treePath, ...extra]);

  writeFile(join(directory, `${name}.stdout.jsonl`), run.stdout);

  return { run, trace: readTrace(tracePath), tree: readOptional(treePath) };
}

function readOptional(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

export function readTrace(path: string): TraceLine[] {
  const text = readOptional(path);

  // SAFETY: every line was written by the runner's TraceWriter as one JSON object.
  return text.split(/\r?\n/u).filter((line) => line !== "").map((line) => JSON.parse(line) as TraceLine);
}

/** The ops of every applied batch after the mount (the first), summed by name. */
export function opsAfterMount(trace: readonly TraceLine[]) {
  const batches = trace.filter((line) => line.type === "batch" && line.status === "applied").slice(1);
  const entries = batches.flatMap((batch) => Object.entries(batch.ops ?? {}));
  const names = [...new Set(entries.map(([name]) => name))];

  return Object.fromEntries(names.map((name) => [name, entries.filter(([other]) => other === name).reduce((sum, [, count]) => sum + count, 0)]));
}

/** A tree dump the runner wrote with --tree. */
export function parseDump(text: string): Dump {
  // SAFETY: the text is a --tree file, which is tree::dump_json.
  return JSON.parse(text) as Dump;
}

export function idsByKey(text: string) {
  return Object.fromEntries(flatten(parseDump(text)).flatMap((node) => (node.key ? [[node.key, node.id]] : [])));
}

export function fresh(tree: string): string {
  return withoutIds(tree);
}
