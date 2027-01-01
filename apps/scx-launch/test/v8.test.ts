/**
 * The same cases in our V8 (rows 32 and 33): core/ is bundled and run by scx-js-run, which has no ICU. It needs a built
 * engine: SCX_JS_RUN names the executable, or one of the build folders has it.
 */
import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

import { EXPECTED, results } from "./cases.ts";
import type { Results } from "./cases.ts";
import { planted } from "./plants.ts";

const ROOT = resolve(import.meta.dir, "..", "..", "..");

const EXECUTABLE = process.platform === "win32" ? "scx-js-run.exe" : "scx-js-run";

function runner(): string {
  const built = ["win-debug", "mac-debug", "win-release", "mac-release"].map((preset) => join(ROOT, "build", preset, "bin", EXECUTABLE));
  const found = [process.env["SCX_JS_RUN"] ?? "", ...built].find((path) => path !== "" && existsSync(path));

  if (found === undefined) throw new Error("no scx-js-run: build the engine, or set SCX_JS_RUN");

  return found;
}

type Line = { readonly type: string; readonly text?: string; readonly ok?: boolean };

async function inV8(): Promise<Results> {
  const directory = join(ROOT, "build", "launch-v8");

  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "v8-entry.ts")],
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
  const run = Bun.spawnSync([runner(), "--eval", join(directory, "v8-entry.js")]);

  const lines: Line[] = run.stdout
    .toString()
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line));

  const printed = lines.find((line) => line.type === "console")?.text;

  if (printed === undefined) throw new Error(`scx-js-run printed no result:\n${run.stdout.toString()}${run.stderr.toString()}`);

  return JSON.parse(printed);
}

const engine = await inV8();

test("[fold-in-v8]", () => {
  expect(results().folded).toEqual(EXPECTED.folded);
  expect(engine.folded).toEqual(EXPECTED.folded);
  expect(engine.found).toEqual(EXPECTED.found);
});

test("[answers-in-v8]", () => {
  expect(results().answered).toEqual(EXPECTED.answered);
  expect(engine.answered).toEqual(EXPECTED.answered);
});
