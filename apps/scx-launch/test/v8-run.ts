/**
 * Bundles a file of this folder and runs it in our V8 (scx-js-run, which has no ICU). It needs a built engine: SCX_JS_RUN names
 * the executable, or one of the build folders has it.
 */
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

import { planted } from "./plants.ts";

const ROOT = resolve(import.meta.dir, "..", "..", "..");

const EXECUTABLE = process.platform === "win32" ? "scx-js-run.exe" : "scx-js-run";

function runner(presets: readonly string[]): string {
  const built = presets.map((preset) => join(ROOT, "build", preset, "bin", EXECUTABLE));
  const found = [process.env["SCX_JS_RUN"] ?? "", ...built].find((path) => path !== "" && existsSync(path));

  if (found === undefined) throw new Error("no scx-js-run: build the engine, or set SCX_JS_RUN");

  return found;
}

type Line = { readonly type: string; readonly text?: string };

/** What the entry printed with console.log, which it does once, as JSON. */
export async function inV8<T>(entry: string, presets: readonly string[], flags: readonly string[] = []): Promise<T> {
  const directory = join(ROOT, "build", "launch-v8");

  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, entry)],
    format: "iife",
    target: "browser",
    outdir: directory,
    plugins: [
      {
        name: "scx-launch-plant",
        setup(build) {
          build.onLoad({ filter: /\.ts$/u }, async ({ path }) => ({ contents: planted(path, await Bun.file(path).text()), loader: "ts" }));
        },
      },
    ],
  });

  if (!built.success) throw new Error(built.logs.join("\n"));
  const run = Bun.spawnSync([runner(presets), ...flags, "--eval", join(directory, entry.replace(/\.ts$/u, ".js"))]);

  const lines: Line[] = run.stdout
    .toString()
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line));

  const printed = lines.find((line) => line.type === "console")?.text;

  if (printed === undefined) throw new Error(`scx-js-run printed no result:\n${run.stdout.toString()}${run.stderr.toString()}`);

  return JSON.parse(printed);
}
