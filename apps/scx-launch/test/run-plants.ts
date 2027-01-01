/**
 * Runs every planted bug and wants its rule to fail. Also fails when a rule of the test files has no plant.
 * `bun run launch:test:plants`, or with names to run only those.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { PLANTS } from "./plants.ts";
import type { Plant } from "./plants.ts";

const ROOT = resolve(import.meta.dir, "..", "..", "..");

const PRELOAD = "./apps/scx-launch/test/preload.ts";

const TITLE = /^(?:propTest\(\s+|test\()"([^"]+)"/gmu;

/** The rules of the test files that no plant names. */
function unplanted(): string[] {
  const files = [...new Set(PLANTS.map((plant) => plant.test).filter((file) => file !== undefined))];
  const titles = files.flatMap((file) => [...readFileSync(resolve(ROOT, file), "utf8").matchAll(TITLE)].map((found) => found[1] ?? ""));

  return titles.filter((title) => !PLANTS.some((plant) => plant.rule === title));
}

/** Null when the plant was caught by its rule, else what happened. */
function survived(plant: Plant): string | null {
  const literal = plant.rule.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const args = plant.command === undefined ? ["test", "--preload", PRELOAD, `./${plant.test}`, "-t", `^${literal}$`] : ["--preload", PRELOAD, ...plant.command];
  const run = Bun.spawnSync([process.execPath, ...args], { cwd: ROOT, env: { ...process.env, SCX_PLANT_BUG: plant.rule } });
  const output = `${run.stdout.toString()}${run.stderr.toString()}`;
  const caught = plant.command === undefined ? output.includes(`(fail) ${plant.rule}`) : output.includes(plant.says ?? "");

  return run.exitCode !== 0 && caught && !output.includes(`plant ${plant.rule}:`) ? null : output.slice(-2000);
}

const wanted = process.argv.slice(2);

const missing = unplanted();

let failures = missing.length;

for (const rule of missing) console.log(`no plant for ${rule}`);

for (const plant of PLANTS.filter((each) => wanted.length === 0 || wanted.includes(each.rule))) {
  const output = survived(plant);

  console.log(`${output === null ? "caught  " : "SURVIVED"} ${plant.rule}`);

  if (output !== null) {
    failures += 1;
    console.log(output);
  }
}

process.exitCode = failures === 0 ? 0 : 1;
