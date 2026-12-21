import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";

import { sidesAvailable } from "./hosts/observe.ts";
import { PLANTS, isNative } from "./plants/plants.ts";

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
const ARTIFACTS = join("artifacts", "tear", "t1");
const PROPS_DIRECTORY = join("tools", "tear", "props");

/**
 * How many test files or plants run at once. Each case already runs in its own processes (the native hosts) or engine (WASM), and the
 * files and plants share nothing but the machine, so they run side by side; one core is left for the hosts they start.
 */
const PARALLEL = Math.max(1, Math.min(4, availableParallelism() - 1));

/** Runs `work` on every item, at most `limit` at a time. */
async function inPool<T>(items: readonly T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;

  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const item = items[next];

      next += 1;

      if (item !== undefined) await work(item);
    }
  };

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/** The shrunk app of a plant may have at most this many nodes (T1 row [plants-shrink-small]). */
const MAX_SHRUNK_NODES = 5;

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
  await timed("tear gen tests", () => expectZero([process.execPath, "test", join("tools", "tear", "gen")]));
}

const stepTimes: Record<string, number> = {};

/** Runs one part of a step and prints and keeps how long it took ([step-times]). */
async function timed<T>(name: string, body: () => Promise<T>): Promise<T> {
  const started = performance.now();
  const result = await body();
  const seconds = (performance.now() - started) / 1000;

  stepTimes[name] = seconds;
  console.log(`tear step "${name}": ${seconds.toFixed(1)} s`);

  return result;
}

function propFiles(): readonly string[] {
  return readdirSync(PROPS_DIRECTORY)
    .filter((name) => name.endsWith(".prop.test.ts"))
    .map((name) => `./${join(PROPS_DIRECTORY, name)}`);
}

/** Each rule file in its own `bun test`, several at once; each file's output is printed whole when it ends. */
async function propsStep(env: Readonly<Record<string, string>>): Promise<void> {
  await timed(`rules (bun test tools/tear/props, ${PARALLEL} files at a time)`, () =>
    inPool(propFiles(), PARALLEL, async (file) => {
      await timed(`rules ${file}`, () => expectZero([process.execPath, "test", file], env));
    }),
  );
  await timed("cost per case", () => expectZero([process.execPath, join("tools", "tear", "cost.ts")]));
}

/** The nightly run also prints 50 apps and checks that each builds the tree its interpreter builds ([printed-equals-interpreter]). */
async function printedStep(seed: string): Promise<void> {
  await timed("printed apps equal the interpreter", () =>
    expectZero([process.execPath, join("tools", "tear", "printed-check.ts"), "batch", "50", seed, join(ARTIFACTS, "printed-nightly")]),
  );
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
  // An .example that fails says "Explicit example #N failed: " first; the rule's own message follows.
  return (/^\s*Error:\s+(.*)$/mu.exec(output)?.[1] ?? "").replace(/^Explicit example #\d+ failed: /u, "");
}

function tokenOf(output: string): string {
  return /PBT_REPLAY=(tpbt2_\S+)/u.exec(output)?.[1] ?? "";
}

function counterexampleOf(output: string): string {
  return /Minimal counterexample:\n([\s\S]*?)\n\n/u.exec(output)?.[1]?.trim() ?? "";
}

function shrunkNodes(output: string): number {
  return Number(/^\s*nodes: (\d+)$/mu.exec(output)?.[1] ?? Number.NaN);
}

/** The shrunk spec of a mount-rule failure, printed as the app it is, checked to equal the interpreter's tree, and type-checked. */
async function showShrunkApp(plant: Plant, output: string, log: string[]): Promise<void> {
  const nodes = shrunkNodes(output);
  const specJson = /^\s*spec-json: (\{.*\})$/mu.exec(output)?.[1];

  if (specJson === undefined) return;

  if (!(nodes <= MAX_SHRUNK_NODES)) fail(`plant ${plant.name}: the shrunk app has ${nodes} nodes, more than ${MAX_SHRUNK_NODES}\n${output}`);
  const directory = join(ARTIFACTS, "printed", plant.name);

  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "spec.json"), specJson);
  // SAFETY: the line is the JSON of an AppSpec that the rule itself wrote.
  log.push(`  shrunk app (${nodes} nodes), ${join(directory, "app.tsx")}:`);
  const checked = await spawnAndRead([process.execPath, join("tools", "tear", "printed-check.ts"), "spec", join(directory, "spec.json"), directory], {});

  if (checked.code !== 0) fail(`plant ${plant.name}: printed-equals-interpreter failed\n${checked.output}`);
  log.push(readFileSync(join(directory, "app.tsx"), "utf8").trimEnd().replaceAll(/^/gmu, "    "));
  log.push(`  ${checked.output.trim()}`);
  writeFileSync(join(directory, "tsconfig.json"), `${JSON.stringify({ extends: "../../../../../tsconfig.json", include: ["app.tsx"] })}\n`);
  const typed = await spawnAndRead(["bunx", "--bun", "tsc", "-p", directory], {});

  if (typed.code !== 0) fail(`plant ${plant.name}: the printed app does not type-check [printed-typechecks]\n${typed.output}`);
  log.push("  printed app type-checks");
}

/** A plant whose rule reads the native hosts is skipped on a job with no native build (only ubuntu may have none). */
function skippedHere(plant: Plant): boolean {
  if (!(isNative(plant) || plant.needsNative === true) || sidesAvailable().native.length > 0) return false;

  if (process.platform !== "linux") fail(`plant ${plant.name} needs the native build and ${process.platform} has none: ${sidesAvailable().missing.join("; ")}`);
  console.log(`plant ${plant.name}: SKIPPED on this job, which has no native build (it runs on the Windows and macOS jobs)`);

  return true;
}

async function proveOnePlant(plant: Plant): Promise<void> {
  if (skippedHere(plant)) return;
  const log: string[] = [];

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
  log.push(`plant ${plant.name}: ${plant.rule} failed with "${error}"`);
  log.push(`  shrunk to: ${counterexampleOf(planted.output)}`);
  log.push(`  replay: PBT_REPLAY=${token} (failed the same way; passes without the plant)`);
  await showShrunkApp(plant, replayed.output, log);
  // One block per plant: the plants run side by side, so their lines are printed together when each ends.
  console.log(log.join("\n"));
}

async function plantStep(nightly: boolean): Promise<void> {
  mkdirSync(ARTIFACTS, { recursive: true });

  for (const title of ruleTitles()) {
    if (!PLANTS.some((plant) => plant.rule === title)) fail(`the test "${title}" has no plant in tools/tear/plants/plants.ts`);
  }

  const due = PLANTS.filter((plant) => nightly || plant.nightly !== true);

  for (const plant of PLANTS.filter((each) => !due.includes(each))) console.log(`plant ${plant.name}: proven by the nightly run only`);

  await inPool(due, PARALLEL, async (plant) => {
    await timed(`plant ${plant.name}`, () => proveOnePlant(plant));
  });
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
      await printedStep(nightlySeed());
      await plantStep(true);
      break;
    case "plant":
      await plantStep(false);
      break;
    default:
      fail(`usage: bun tools/tear/run.ts <tear | props | plant | nightly>, got "${mode}"`);
  }

  mkdirSync(ARTIFACTS, { recursive: true });
  writeFileSync(join(ARTIFACTS, `times-${mode}.json`), `${JSON.stringify({ platform: process.platform, steps: stepTimes }, null, 2)}\n`);
  console.log(`tear ${mode}: ${((performance.now() - started) / 1000).toFixed(1)} s`);
}

await main(Bun.argv[2]);
