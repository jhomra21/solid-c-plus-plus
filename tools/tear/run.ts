import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { PLANTS } from "./plants/plants.ts";

import type { Plant } from "./plants/plants.ts";

/**
 * The only entry for the tear scripts: `bun tools/tear/run.ts <tear | props | plant | nightly>` (package.json: test:tear, test:props,
 * test:tear:plant, test:tear:nightly). It fails on every exit code but 0: tear's 1 is a failure it found, its 2 is "nothing ran
 * (inconclusive)" and its 3 is a usage or setup error, and none of them may read as a pass in CI.
 *
 * Ways it can fail, each with its own message:
 *  1. `bunx --bun tear` is missing or is not 0.4.0 (the launcher, the pin).
 *  2. A command ends with a code other than 0 (named with the code and what tear means by it).
 *  3. A plant run does not fail with the rule's name, gives no replay token, does not fail again on replay with the same error, or
 *     the token passes without the plant.
 *  4. A test has no plant.
 *  5. SCX_PLANT_BUG is set for a run that is not a plant run.
 */

const TEAR_VERSION = "0.4.0";
const ARTIFACTS = join("artifacts", "tear", "t0");
const PROPS_DIRECTORY = join("tools", "tear", "props");

const CODE_MEANING: ReadonlyMap<number, string> = new Map([
  [1, "a failure was found"],
  [2, "inconclusive: nothing ran or it could not decide"],
  [3, "a usage or setup error"],
]);

type Finished = { readonly code: number; readonly output: string };

async function spawnAndRead(command: readonly string[], env: Readonly<Record<string, string>>): Promise<Finished> {
  const process_ = Bun.spawn([...command], { env: { ...Bun.env, ...env }, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([new Response(process_.stdout).text(), new Response(process_.stderr).text(), process_.exited]);

  return { code, output: stdout + stderr };
}

async function run(command: readonly string[], env: Readonly<Record<string, string>> = {}): Promise<Finished> {
  const finished = await spawnAndRead(command, env);

  process.stdout.write(finished.output);

  return finished;
}

function fail(message: string): never {
  console.error(`tear: ${message}`);

  return process.exit(1);
}

async function expectZero(command: readonly string[], env: Readonly<Record<string, string>> = {}): Promise<Finished> {
  const finished = await run(command, env);

  if (finished.code !== 0) {
    const meaning = CODE_MEANING.get(finished.code) ?? "unexpected";

    fail(`${command.join(" ")} ended with code ${finished.code} (${meaning}); only 0 passes`);
  }

  return finished;
}

function modelFiles(): readonly string[] {
  const directory = join("tools", "tear", "models");

  if (!existsSync(directory)) return [];

  return readdirSync(directory)
    .filter((file) => file.endsWith(".tear.ts"))
    .map((file) => join(directory, file));
}

async function tearStep(): Promise<void> {
  const version = await expectZero(["bunx", "--bun", "tear", "--version"]);

  if (!version.output.includes(TEAR_VERSION)) fail(`bunx --bun tear is not ${TEAR_VERSION}: ${version.output.trim()}`);
  const models = modelFiles();

  if (models.length > 0) await expectZero(["bunx", "--bun", "tear", "test", ...models, "--runs", "50", "--seed", "1"]);
  await expectZero([process.execPath, "test", join("tools", "tear", "gen")]);
}

async function propsStep(env: Readonly<Record<string, string>>): Promise<void> {
  await expectZero([process.execPath, "test", PROPS_DIRECTORY], env);
}

function nightlySeed(): string {
  const today = new Date();

  return String(today.getUTCFullYear() * 10_000 + (today.getUTCMonth() + 1) * 100 + today.getUTCDate());
}

function ruleTitles(): readonly string[] {
  const titles: string[] = [];

  for (const file of readdirSync(PROPS_DIRECTORY).filter((name) => name.endsWith(".prop.test.ts"))) {
    for (const match of readFileSync(join(PROPS_DIRECTORY, file), "utf8").matchAll(/propTest\(\s*"([a-z0-9-]+)"/gu)) {
      if (match[1] !== undefined) titles.push(match[1]);
    }
  }

  return titles;
}

function plantCommand(plant: Plant): readonly string[] {
  return [process.execPath, "test", "--preload", "./tools/tear/plants/preload.ts", `./${plant.test}`, "-t", `${plant.rule}$`];
}

function firstError(output: string): string {
  return /^\s*Error:\s+(.*)$/mu.exec(output)?.[1] ?? "";
}

function tokenOf(output: string): string {
  return /PBT_REPLAY=(tpbt2_\S+)/u.exec(output)?.[1] ?? "";
}

function counterexampleOf(output: string): string {
  return /Minimal counterexample:\n([\s\S]*?)\n\n/u.exec(output)?.[1]?.trim() ?? "";
}

async function proveOnePlant(plant: Plant): Promise<void> {
  const env = { SCX_PLANT_BUG: plant.name, PBT_FAILURE_DIR: join(ARTIFACTS, "plant-failures") };
  const planted = await spawnAndRead(plantCommand(plant), env);

  writeFileSync(join(ARTIFACTS, `plant-${plant.name}.txt`), planted.output);

  if (planted.code !== 1) fail(`plant ${plant.name}: the run ended with code ${planted.code}, not 1 (a failure found)\n${planted.output}`);
  const error = firstError(planted.output);

  if (!error.startsWith(`${plant.rule}:`)) fail(`plant ${plant.name}: the failure is not the rule ${plant.rule}: ${error}`);
  const token = tokenOf(planted.output);

  if (token === "") fail(`plant ${plant.name}: the failure printed no replay token`);
  const replayed = await spawnAndRead(plantCommand(plant), { ...env, PBT_REPLAY: token });

  writeFileSync(join(ARTIFACTS, `replay-${plant.name}.txt`), replayed.output);

  if (replayed.code !== 1 || firstError(replayed.output) !== error) fail(`plant ${plant.name}: the token did not fail the same way (code ${replayed.code}): ${firstError(replayed.output)}`);
  const fixed = await spawnAndRead(plantCommand(plant), { PBT_REPLAY: token, PBT_FAILURE_DIR: env.PBT_FAILURE_DIR });

  writeFileSync(join(ARTIFACTS, `fixed-${plant.name}.txt`), fixed.output);

  if (fixed.code !== 0) fail(`plant ${plant.name}: the token fails without the plant (code ${fixed.code})\n${fixed.output}`);
  console.log(`plant ${plant.name}: ${plant.rule} failed with "${error}"`);
  console.log(`  shrunk to: ${counterexampleOf(planted.output)}`);
  console.log(`  replay: PBT_REPLAY=${token} (failed the same way; passes without the plant)`);
}

async function plantStep(): Promise<void> {
  mkdirSync(ARTIFACTS, { recursive: true });

  for (const title of ruleTitles()) {
    if (!PLANTS.some((plant) => plant.rule === title)) fail(`the test "${title}" has no plant in tools/tear/plants/plants.ts`);
  }

  for (const plant of PLANTS) await proveOnePlant(plant);
}

async function main(mode: string | undefined): Promise<void> {
  const planted = Bun.env["SCX_PLANT_BUG"];

  if (mode !== "plant" && planted !== undefined && planted !== "") fail(`SCX_PLANT_BUG=${planted} is set for "${mode}"; only the plant run may plant a bug`);
  const started = performance.now();

  switch (mode) {
    case "tear":
      await tearStep();
      break;
    case "props":
      await propsStep({});
      break;
    case "nightly":
      await propsStep({ PBT_PROFILE: "nightly", PBT_SEED: nightlySeed() });
      break;
    case "plant":
      await plantStep();
      break;
    default:
      fail(`usage: bun tools/tear/run.ts <tear | props | plant | nightly>, got "${mode}"`);
  }

  console.log(`tear ${mode}: ${((performance.now() - started) / 1000).toFixed(1)} s`);
}

await main(Bun.argv[2]);
