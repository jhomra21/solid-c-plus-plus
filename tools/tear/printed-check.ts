import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { sample } from "@anomaly/tear/pbt";

import { appGen } from "./gen/app.ts";
import { mounted } from "./gen/edits.ts";
import { printApp } from "./gen/print-app.ts";
import { SCHEMA_TABLES } from "./gen/tables.ts";
import { buildScript, genAppBundle } from "./hosts/bundle.ts";
import { runOnWasm } from "./hosts/wasm.ts";

import type { AppSpec } from "./gen/spec.ts";

/**
 * Row [printed-equals-interpreter] of tools/tear/README.md: the printed `app.tsx` of a spec is bundled on its own, run on the
 * WebAssembly module, and its tree (ids included) must equal the tree the interpreter builds from the spec.
 *
 *   bun tools/tear/printed-check.ts spec <spec.json> <dir>   one spec (a plant's shrunk counterexample); writes <dir>/app.tsx
 *   bun tools/tear/printed-check.ts batch <count> <seed> <dir>   the first `count` apps of the generator for a seed (the nightly run)
 *
 * It exits 1 with the first difference, naming the app, and 0 when every printed app equals its interpreter.
 */

async function check(spec: AppSpec, directory: string): Promise<string | undefined> {
  mkdirSync(directory, { recursive: true });
  const entry = join(directory, "app.tsx");

  writeFileSync(entry, printApp(spec));
  // The plant, if one is named, is in neither bundle's way here: this check runs without SCX_PLANT_BUG.
  // The printed app is the mount; its edits are comments.
  const printed = await runOnWasm(await buildScript(entry, undefined), mounted(spec));
  const interpreted = await runOnWasm(await genAppBundle(), mounted(spec));

  if (printed.tree !== interpreted.tree) return `the printed app's tree differs from the interpreter's (${entry})`;

  return undefined;
}

async function checkOne(file: string, directory: string): Promise<number> {
  // SAFETY: the file is the spec-json line of a failure of this test suite.
  const problem = await check(JSON.parse(readFileSync(file, "utf8")) as AppSpec, directory);

  console.log(problem ?? "printed app equals the interpreter");

  return problem === undefined ? 0 : 1;
}

async function checkBatch(count: number, seed: string, directory: string): Promise<number> {
  const specs = sample(appGen(SCHEMA_TABLES), { seed: BigInt(seed), count }).map((drawn) => drawn.value);

  for (const [index, spec] of specs.entries()) {
    const problem = await check(spec, join(directory, String(index)));

    if (problem !== undefined) {
      console.log(`app ${index}: ${problem}`);

      return 1;
    }
  }

  console.log(`printed-equals-interpreter: ${specs.length} apps (seed ${seed}) have the same tree`);

  return 0;
}

const [mode, first = "", second = "", third = ""] = Bun.argv.slice(2);

if (mode === "spec") process.exitCode = await checkOne(first, second);
else if (mode === "batch") process.exitCode = await checkBatch(Number(first), second, third);
else {
  console.error("usage: bun tools/tear/printed-check.ts spec <spec.json> <dir> | batch <count> <seed> <dir>");
  process.exitCode = 2;
}
